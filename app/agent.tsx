import React, { useRef, useEffect, useCallback, useState } from 'react';
import { View, FlatList, StyleSheet, KeyboardAvoidingView, Platform } from 'react-native';
import { Text, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter, useLocalSearchParams } from 'expo-router';

import { useAppTheme } from '../src/hooks/useAppTheme';
import { useAgent } from '../src/contexts/AgentContext';
import { ChatBubble, TypingIndicator } from '../src/components/agent/ChatBubble';
import { QuickReplyBar } from '../src/components/agent/QuickReplyBar';
import { ChatInput } from '../src/components/agent/ChatInput';
import { spacing } from '../src/theme/spacing';
import type { ChatMessage } from '../src/types/agent';
import { logEvent } from '../src/utils/testLog';

export default function AgentScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const { messages, isLoading, quickReplies, sendMessage, resetChat } = useAgent();
  const flatListRef = useRef<FlatList>(null);
  const { initialMessage, source, items } = useLocalSearchParams<{ initialMessage?: string; source?: string; items?: string }>();
  const [resetDone, setResetDone] = useState(false);
  const initialSent = useRef(false);

  // Reset chat when screen mounts
  useEffect(() => {
    resetChat();
    setResetDone(true);
  }, []);

  // Optionally send an opening message (e.g. from "Use first" ideas) once the reset has applied
  useEffect(() => {
    if (resetDone && initialMessage && !initialSent.current) {
      initialSent.current = true;
      logEvent('use_it_up_opened', { source: source ?? 'unknown', ...(items ? { items } : {}) });
      sendMessage(initialMessage);
    }
  }, [resetDone]);

  // Auto-scroll to bottom when messages change
  useEffect(() => {
    if (messages.length > 0) {
      setTimeout(() => {
        flatListRef.current?.scrollToEnd({ animated: true });
      }, 100);
    }
  }, [messages.length, isLoading]);

  const handleSend = useCallback(
    (text: string) => {
      sendMessage(text);
    },
    [sendMessage]
  );

  const handleClose = useCallback(() => {
    router.back();
  }, [router]);

  const backLabel = source === 'grocery' ? 'Back to Grocery' : source === 'recap' ? 'Back to recap' : 'Back';

  const renderMessage = useCallback(
    ({ item }: { item: ChatMessage }) => <ChatBubble message={item} />,
    []
  );

  const keyExtractor = useCallback((item: ChatMessage) => item.id, []);

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={0}
      >
        {/* Header */}
        <View style={[styles.header, { borderBottomColor: theme.colors.outlineVariant }]}>
          <Pressable
            onPress={handleClose}
            hitSlop={12}
            style={styles.backButton}
            accessibilityRole="button"
            accessibilityLabel={backLabel}
          >
            <MaterialCommunityIcons name="chevron-left" size={28} color={theme.colors.primary} />
            <Text style={[styles.backText, { color: theme.colors.primary }]} numberOfLines={1}>
              {backLabel}
            </Text>
          </Pressable>
          <Text
            style={[
              styles.headerTitle,
              { color: theme.colors.onBackground },
            ]}
          >
            {initialMessage ? 'Use it up' : 'Plan Your Week'}
          </Text>
          <View style={styles.headerSide} />
        </View>

        {/* Messages */}
        <FlatList
          ref={flatListRef}
          data={messages}
          renderItem={renderMessage}
          keyExtractor={keyExtractor}
          contentContainerStyle={[styles.messageList, messages.length === 0 && styles.messageListEmpty]}
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <MaterialCommunityIcons
                name="chef-hat"
                size={48}
                color={theme.colors.primary}
                style={styles.emptyIcon}
              />
              <Text style={[styles.emptyTitle, { color: theme.colors.onBackground }]}>
                Ready to plan your meals!
              </Text>
              <Text style={[styles.emptySubtitle, { color: theme.colors.onSurfaceVariant }]}>
                Tell me what you're in the mood for, or tap a suggestion below to get started.
              </Text>
            </View>
          }
          ListFooterComponent={isLoading ? <TypingIndicator /> : null}
        />

        {/* Quick replies */}
        <QuickReplyBar
          replies={quickReplies}
          onSelect={handleSend}
          disabled={isLoading}
        />

        {/* Input */}
        <ChatInput onSend={handleSend} disabled={isLoading} />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  headerSide: {
    flex: 1,
  },
  backButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    marginLeft: -8,
  },
  backText: {
    fontSize: 16,
    fontWeight: '600',
    flexShrink: 1,
  },
  messageList: {
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  messageListEmpty: {
    flexGrow: 1,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xxl * 2,
  },
  emptyIcon: {
    marginBottom: spacing.md,
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: '700',
    marginBottom: spacing.sm,
    textAlign: 'center',
  },
  emptySubtitle: {
    fontSize: 15,
    textAlign: 'center',
    lineHeight: 22,
  },
});
