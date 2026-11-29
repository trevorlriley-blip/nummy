import React, { createContext, useContext, useState, useCallback } from 'react';
import { useRouter } from 'expo-router';
import { ChatMessage, QuickReply, AgentChatRequest, AgentResponse, AgentUserContext } from '../types/agent';
import { useAiFetch } from '../hooks/useAiFetch';
import { useUser } from './UserContext';
import { useMealPlan } from './MealPlanContext';
import { useFeedback } from './FeedbackContext';
import { useRecipes } from './RecipeContext';
import { useMyRecipes } from './MyRecipesContext';
import { buildWizardPrompt } from '../utils/wizardPromptBuilder';
import { matchIdeas } from '../utils/ideaMatch';
import { logEvent } from '../utils/testLog';
import { format } from 'date-fns';

interface AgentContextValue {
  messages: ChatMessage[];
  isLoading: boolean;
  quickReplies: QuickReply[];
  sendMessage: (text: string) => Promise<void>;
  resetChat: () => void;
  isGenerating: boolean;
  generationError: string | null;
  generateFromWizard: (days: string[], tags: string[], customPrompt: string, weekStartDate: string, blend: number) => Promise<void>;
}

const AgentContext = createContext<AgentContextValue | undefined>(undefined);


const DEFAULT_QUICK_REPLIES: QuickReply[] = [
  { label: 'Plan all 7 days', message: 'Plan meals for every day this week' },
  { label: 'Italian', message: "I'm craving Italian food this week" },
  { label: 'Extra healthy', message: 'I want to eat extra healthy this week' },
  { label: 'Quick meals', message: 'I need quick meals under 30 minutes this week' },
  { label: 'More favorites', message: 'Lean heavily into my favorite recipes this week' },
  { label: 'Surprise me', message: 'Surprise me with something new and exciting!' },
];

export function AgentProvider({ children }: { children: React.ReactNode }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [quickReplies, setQuickReplies] = useState<QuickReply[]>(DEFAULT_QUICK_REPLIES);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);

  const router = useRouter();
  const ai = useAiFetch();
  const { user } = useUser();
  const { setDraftPlan, draftRejections } = useMealPlan();
  const { getFeedbackSummaries } = useFeedback();
  const { getRecipeById, addRecipes } = useRecipes();
  const { myRecipes } = useMyRecipes();

  const buildUserContext = useCallback((): AgentUserContext => {
    const feedbackSummaries = getFeedbackSummaries();

    const favoriteRecipeTitles = user.favoriteRecipeIds
      .map((id) => {
        const recipe = getRecipeById(id);
        return recipe?.title ?? '';
      })
      .filter(Boolean);

    const recentRejections = draftRejections.map((r) => {
      const recipe = getRecipeById(r.recipeId);
      return {
        title: recipe?.title ?? r.recipeId,
        mealType: r.mealType,
      };
    });

    return {
      preferences: user.preferences,
      favoriteRecipeTitles,
      feedbackSummaries: feedbackSummaries.map((s) => ({
        title: s.recipeTitle,
        rating: s.averageRating,
        timesMade: s.timesMade,
      })),
      recentRejections,
      currentDate: format(new Date(), 'yyyy-MM-dd'),
      myRecipes,
    };
  }, [user, draftRejections, getFeedbackSummaries, getRecipeById, myRecipes]);

  const sendMessage = useCallback(
    async (text: string) => {
      const userMessage: ChatMessage = {
        id: `msg-${Date.now()}-user`,
        role: 'user',
        content: text,
        timestamp: new Date().toISOString(),
      };

      setMessages((prev) => [...prev, userMessage]);
      setIsLoading(true);
      setQuickReplies([]);

      try {
        const allMessages = [...messages, userMessage];
        const chatRequest: AgentChatRequest = {
          messages: allMessages.map((m) => ({ role: m.role, content: m.content })),
          context: buildUserContext(),
          customRecipes: myRecipes.length > 0 ? myRecipes : undefined,
        };

        const result = await ai('agent/chat', chatRequest);
        if (!result.ok) {
          setMessages((prev) => [
            ...prev,
            {
              id: `msg-${Date.now()}-error`,
              role: 'assistant',
              content: result.failure.message,
              timestamp: new Date().toISOString(),
            },
          ]);
          setQuickReplies([{ label: 'Try again', message: text }]);
          return;
        }
        const data = (await result.res.json()) as AgentResponse;

        // Recipes the text actually recommends (the server also sends everything it searched).
        const ideas = data.plan ? [] : matchIdeas(data.message ?? '', data.extraRecipes ?? []);
        if (!data.plan && (data.extraRecipes?.length ?? 0) > 0) {
          logEvent('ideas_shown', { matched: ideas.length, available: data.extraRecipes?.length ?? 0 });
        }

        const assistantMessage: ChatMessage = {
          id: `msg-${Date.now()}-assistant`,
          role: 'assistant',
          content: data.message,
          timestamp: new Date().toISOString(),
          ...(ideas.length > 0 ? { ideas } : {}),
        };

        setMessages((prev) => [...prev, assistantMessage]);
        setQuickReplies(data.quickReplies);

        // Register extra searched recipes as swap alternatives
        if (data.extraRecipes?.length) {
          addRecipes(data.extraRecipes);
        }

        // If the agent created a plan, register its recipes and navigate to preview
        if (data.plan) {
          const planRecipes = data.plan.days.flatMap((d) => d.meals.map((m) => m.recipe));
          addRecipes(planRecipes);
          setDraftPlan(data.plan);
          // Small delay to let state settle before navigation
          setTimeout(() => {
            router.push('/preview');
          }, 300);
        }
      } catch (error) {
        console.error('Agent chat error:', error);
        const errorMessage: ChatMessage = {
          id: `msg-${Date.now()}-error`,
          role: 'assistant',
          content: 'Something went wrong. Please try again.',
          timestamp: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, errorMessage]);
        setQuickReplies([{ label: 'Try again', message: text }]);
      } finally {
        setIsLoading(false);
      }
    },
    [messages, buildUserContext, addRecipes, setDraftPlan, router, ai]
  );

  const generateFromWizard = useCallback(
    async (days: string[], tags: string[], customPromptText: string, weekStartDate: string, blend: number) => {
      setIsGenerating(true);
      setGenerationError(null);

      try {
        const prompt = buildWizardPrompt(days, tags, customPromptText, weekStartDate);
        const chatRequest: AgentChatRequest = {
          messages: [{ role: 'user', content: prompt }],
          context: { ...buildUserContext(), myRecipeBlend: blend },
          customRecipes: myRecipes.length > 0 ? myRecipes : undefined,
        };

        const result = await ai('agent/chat', chatRequest);
        if (!result.ok) {
          setGenerationError(result.failure.message);
          return;
        }
        const data = (await result.res.json()) as AgentResponse;

        // Register extra searched recipes as swap alternatives
        if (data.extraRecipes?.length) {
          addRecipes(data.extraRecipes);
        }

        if (data.plan) {
          const planRecipes = data.plan.days.flatMap((d) => d.meals.map((m) => m.recipe));
          addRecipes(planRecipes);
          setDraftPlan(data.plan);
          setTimeout(() => {
            router.push('/preview');
          }, 300);
        } else {
          setGenerationError(
            data.message || 'Failed to generate a plan. Please try again.'
          );
        }
      } catch (error) {
        console.error('Wizard generation error:', error);
        setGenerationError('Something went wrong. Please try again.');
      } finally {
        setIsGenerating(false);
      }
    },
    [buildUserContext, addRecipes, setDraftPlan, router, ai]
  );

  const resetChat = useCallback(() => {
    setMessages([]);
    setQuickReplies(DEFAULT_QUICK_REPLIES);
    setIsLoading(false);
  }, []);

  return (
    <AgentContext.Provider
      value={{
        messages,
        isLoading,
        quickReplies,
        sendMessage,
        resetChat,
        isGenerating,
        generationError,
        generateFromWizard,
      }}
    >
      {children}
    </AgentContext.Provider>
  );
}

export function useAgent() {
  const context = useContext(AgentContext);
  if (!context) throw new Error('useAgent must be used within AgentProvider');
  return context;
}
