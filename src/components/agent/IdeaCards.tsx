import React, { useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { addDays, format, isBefore, parseISO, startOfDay } from 'date-fns';

import { useAppTheme } from '../../hooks/useAppTheme';
import { useMealPlan } from '../../contexts/MealPlanContext';
import { useGroceryList } from '../../contexts/GroceryListContext';
import { useUser } from '../../contexts/UserContext';
import { Recipe } from '../../types/recipe';
import { recipeOnList } from '../../utils/orderList';
import { logEvent } from '../../utils/testLog';
import { spacing } from '../../theme/spacing';

const NO_PLAN_TITLE = 'Make a plan first';
const NO_PLAN_BODY = 'Create a meal plan from the Meal Plan tab, then come back and add this.';

/** Recipe ideas under an assistant message, each with "Add to a night" and "Add ingredients to my list". */
export function IdeaCards({ ideas }: { ideas: Recipe[] }) {
  return (
    <View style={styles.wrap}>
      {ideas.map((r) => (
        <IdeaCard key={r.id} recipe={r} />
      ))}
    </View>
  );
}

function IdeaCard({ recipe }: { recipe: Recipe }) {
  const theme = useAppTheme();
  const { user } = useUser();
  const { currentPlan, addMealToDate } = useMealPlan();
  const { groceryList, addRecipeToList } = useGroceryList();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [placedLabel, setPlacedLabel] = useState<string | null>(null);

  const onList = recipeOnList(groceryList, recipe.id);

  const nights = !currentPlan
    ? []
    : Array.from({ length: 7 }, (_, i) => {
        const date = format(addDays(parseISO(currentPlan.weekStartDate), i), 'yyyy-MM-dd');
        const dinner = currentPlan.days.find((d) => d.date === date)?.meals.find((m) => m.mealType === 'dinner');
        return { date, dinner, past: isBefore(parseISO(date), startOfDay(new Date())) };
      }).filter((n) => !n.past);

  const openPicker = () => {
    if (!currentPlan) return Alert.alert(NO_PLAN_TITLE, NO_PLAN_BODY);
    setPickerOpen(true);
  };

  const pick = (date: string) => {
    const servings = user.preferences?.familySize ?? recipe.servings;
    const result = addMealToDate(date, recipe, servings);
    setPickerOpen(false);
    if (result === 'no-plan') return Alert.alert(NO_PLAN_TITLE, NO_PLAN_BODY);
    setPlacedLabel(format(parseISO(date), 'EEEE'));
    logEvent('idea_added', { target: 'plan', recipeId: recipe.id, title: recipe.title, replaced: result === 'replaced' });
  };

  const addToList = () => {
    const result = addRecipeToList(recipe);
    if (result.status === 'no-list') return Alert.alert(NO_PLAN_TITLE, NO_PLAN_BODY);
    if (result.status === 'already') return;
    logEvent('idea_added', { target: 'list', recipeId: recipe.id, title: recipe.title, added: result.added, merged: result.merged, haveIt: result.haveIt });
    const parts = [`${result.added} new item${result.added === 1 ? '' : 's'}`];
    if (result.merged > 0) parts.push(`${result.merged} combined with items already on your list`);
    if (result.haveIt > 0) parts.push(`${result.haveIt} you already have`);
    Alert.alert('Added to your list', parts.join(', ') + '.');
  };

  return (
    <View style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant }]}>
      <View style={styles.titleRow}>
        <MaterialCommunityIcons name="silverware-fork-knife" size={18} color={theme.colors.primary} />
        <Text variant="titleSmall" style={{ flex: 1, color: theme.colors.onSurface, fontWeight: '600' }}>
          {recipe.title}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button mode={placedLabel ? 'contained-tonal' : 'contained'} compact icon={placedLabel ? 'check' : 'calendar-plus'} onPress={openPicker}>
          {placedLabel ? `On ${placedLabel}` : 'Add to a night'}
        </Button>
        <Button mode={onList ? 'contained-tonal' : 'outlined'} compact icon={onList ? 'check' : 'cart-plus'} onPress={addToList} disabled={onList}>
          {onList ? 'On your list' : 'Add ingredients to my list'}
        </Button>
      </View>

      <Modal transparent animationType="fade" visible={pickerOpen} onRequestClose={() => setPickerOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setPickerOpen(false)}>
          <Pressable style={[styles.sheet, { backgroundColor: theme.colors.surface }]} onPress={() => {}}>
            <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
              Which night for {recipe.title}?
            </Text>
            {nights.length === 0 ? (
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                No nights left in this week's plan.
              </Text>
            ) : (
              <ScrollView style={{ maxHeight: 360 }}>
                {nights.map((n) => (
                  <Pressable key={n.date} onPress={() => pick(n.date)} style={styles.nightRow} accessibilityRole="button">
                    <View style={{ flex: 1 }}>
                      <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
                        {format(parseISO(n.date), 'EEEE, MMM d')}
                      </Text>
                      <Text variant="bodySmall" style={{ color: n.dinner ? theme.colors.error : theme.colors.onSurfaceVariant }}>
                        {n.dinner ? `Replaces ${n.dinner.recipe.title}` : 'Open'}
                      </Text>
                    </View>
                    <MaterialCommunityIcons name="chevron-right" size={20} color={theme.colors.onSurfaceVariant} />
                  </Pressable>
                ))}
              </ScrollView>
            )}
            <Button onPress={() => setPickerOpen(false)}>Cancel</Button>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: spacing.md, gap: spacing.sm, marginBottom: spacing.sm },
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: spacing.sm, gap: spacing.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: spacing.lg },
  sheet: { borderRadius: 16, padding: spacing.md, gap: spacing.sm },
  nightRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.sm },
});
