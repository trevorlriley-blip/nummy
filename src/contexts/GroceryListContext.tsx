import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { GroceryList, GroceryItem } from '../types/groceryList';
import { StoreSection } from '../types/recipe';
import { sampleGroceryList } from '../data/groceryList';
import { generateGroceryList, applyConsolidation } from '../utils/groceryListGenerator';
import { useMealPlan } from './MealPlanContext';
import { STORAGE_KEYS, saveToStorage, loadFromStorage } from '../utils/storage';
import { markHaveIt, SNAPSHOT_MAX_AGE_MS } from '../utils/pantryMatch';
import { logEvent } from '../utils/testLog';
import { useAiFetch } from '../hooks/useAiFetch';
import { usePantry } from './PantryContext';
import { useOrdering } from './OrderingContext';
import { addExtras, addRecipeIngredients } from '../utils/orderList';
import { Recipe } from '../types/recipe';

interface MergeGroup {
  ids: string[];
  name: string;
  quantity: number;
  unit: string;
}

interface GroceryListContextValue {
  groceryList: GroceryList | null;
  isConsolidating: boolean;
  toggleItemChecked: (itemId: string) => void;
  checkAllInSection: (category: StoreSection) => void;
  uncheckAll: () => void;
  /** Marks items matching the given pantry names as haveIt (replacing earlier matches). Returns the match count. */
  applyPantryMatch: (pantryNames: string[]) => number;
  setItemHaveIt: (itemId: string, haveIt: boolean) => void;
  /** Adds a recipe's ingredients to the current list. `no-list` = there is no plan/list for the viewed week. */
  addRecipeToList: (recipe: Recipe) => { status: 'added' | 'already' | 'no-list'; added: number; merged: number; haveIt: number };
  haveItItems: GroceryItem[];
  haveItCount: number;
  checkedCount: number;
  totalCount: number;
  totalCost: number;
  checkedCost: number;
}

const GroceryListContext = createContext<GroceryListContextValue | undefined>(undefined);

export function GroceryListProvider({ children }: { children: React.ReactNode }) {
  const { currentPlan } = useMealPlan();
  const ai = useAiFetch();
  const { snapshot } = usePantry();
  const { staples, requests, ready: orderingReady } = useOrdering();
  // Latest values for use inside async callbacks
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const aiRef = useRef(ai);
  aiRef.current = ai;
  const [groceryLists, setGroceryLists] = useState<Record<string, GroceryList>>({
    [sampleGroceryList.mealPlanId]: sampleGroceryList,
  });
  const [isConsolidating, setIsConsolidating] = useState(false);
  const isLoaded = useRef(false);

  // Load grocery lists from storage
  useEffect(() => {
    loadFromStorage<Record<string, GroceryList>>(STORAGE_KEYS.GROCERY_LISTS).then((stored) => {
      if (stored && Object.keys(stored).length > 0) {
        setGroceryLists(stored);
      }
      isLoaded.current = true;
    });
  }, []);

  // Persist grocery lists
  useEffect(() => {
    if (isLoaded.current) {
      saveToStorage(STORAGE_KEYS.GROCERY_LISTS, groceryLists);
    }
  }, [groceryLists]);

  // Auto-generate and consolidate grocery list when a new plan is selected
  useEffect(() => {
    if (!currentPlan || groceryLists[currentPlan.id]) return;

    // A snapshot from the last 3 days is applied to every freshly generated list
    const applyRecentSnapshot = (list: GroceryList, stage: string): GroceryList => {
      const snap = snapshotRef.current;
      if (!snap || Date.now() - Date.parse(snap.takenAt) > SNAPSHOT_MAX_AGE_MS) return list;
      const { list: matched, count } = markHaveIt(list, snap.items.map((i) => i.name));
      logEvent('list_matched', { count, auto: true, stage });
      return matched;
    };

    const basicList = applyRecentSnapshot(generateGroceryList(currentPlan), 'generated');
    setGroceryLists((prev) => ({ ...prev, [currentPlan.id]: basicList }));

    const allItems = basicList.sections.flatMap((s) =>
      s.items.map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, unit: i.unit, category: i.category }))
    );

    setIsConsolidating(true);
    // Runs in the background: on any failure the basic list stays, and aiFetch logs ai_error.
    aiRef.current('consolidate-grocery', { items: allItems })
      .then((result) => (result.ok ? result.res.json() : Promise.reject(result.failure.reason)))
      .then((data: { groups: MergeGroup[] }) => {
        if (data.groups?.length) {
          const consolidated = applyRecentSnapshot(applyConsolidation(basicList, data.groups), 'consolidated');
          setGroceryLists((prev) => ({ ...prev, [basicList.mealPlanId]: consolidated }));
        }
      })
      .catch(() => {/* keep basic list on failure */})
      .finally(() => setIsConsolidating(false));
  }, [currentPlan?.id]);

  const groceryList = currentPlan ? (groceryLists[currentPlan.id] ?? null) : null;
  const groceryListRef = useRef(groceryList);
  groceryListRef.current = groceryList;

  const updateCurrentList = useCallback(
    (updater: (list: GroceryList) => GroceryList) => {
      if (!currentPlan) return;
      setGroceryLists((prev) => {
        const current = prev[currentPlan.id];
        if (!current) return prev;
        const next = updater(current);
        return next === current ? prev : { ...prev, [currentPlan.id]: next };
      });
    },
    [currentPlan?.id]
  );

  // Merge weekly staples + family requests into the current list (after consolidation settles).
  // Idempotent: adds what's missing, prunes what was deleted, and pantry-matches only the new items.
  useEffect(() => {
    if (!orderingReady || isConsolidating || !groceryList) return;
    const snap = snapshotRef.current;
    const fresh = snap && Date.now() - Date.parse(snap.takenAt) <= SNAPSHOT_MAX_AGE_MS;
    const { list: merged, matched } = addExtras(
      groceryList,
      staples,
      requests,
      fresh ? snap.items.map((i) => i.name) : null
    );
    if (merged !== groceryList) {
      updateCurrentList(() => merged);
      if (fresh && matched > 0) logEvent('list_matched', { count: matched, auto: true, stage: 'extras' });
    }
  }, [orderingReady, staples, requests, isConsolidating, groceryList?.id]);

  const addRecipeToList = useCallback(
    (recipe: Recipe) => {
      const list = groceryListRef.current;
      if (!list) return { status: 'no-list' as const, added: 0, merged: 0, haveIt: 0 };
      const snap = snapshotRef.current;
      const fresh = snap && Date.now() - Date.parse(snap.takenAt) <= SNAPSHOT_MAX_AGE_MS;
      const result = addRecipeIngredients(list, recipe, fresh ? snap.items.map((i) => i.name) : null);
      if (result.list === list) return { status: 'already' as const, added: 0, merged: 0, haveIt: 0 };
      groceryListRef.current = result.list;
      updateCurrentList(() => result.list);
      return { status: 'added' as const, added: result.added, merged: result.merged, haveIt: result.haveIt };
    },
    [updateCurrentList]
  );

  const toggleItemChecked = useCallback(
    (itemId: string) => {
      updateCurrentList((list) => {
        let checkedItems = list.checkedItems;
        const sections = list.sections.map((section) => ({
          ...section,
          items: section.items.map((item) => {
            if (item.id === itemId) {
              checkedItems += item.isChecked ? -1 : 1;
              return { ...item, isChecked: !item.isChecked };
            }
            return item;
          }),
        }));
        return { ...list, sections, checkedItems };
      });
    },
    [updateCurrentList]
  );

  const checkAllInSection = useCallback(
    (category: StoreSection) => {
      updateCurrentList((list) => {
        let checkedItems = list.checkedItems;
        const sections = list.sections.map((section) => {
          if (section.category !== category) return section;
          return {
            ...section,
            items: section.items.map((item) => {
              if (!item.isChecked) checkedItems++;
              return { ...item, isChecked: true };
            }),
          };
        });
        return { ...list, sections, checkedItems };
      });
    },
    [updateCurrentList]
  );

  const uncheckAll = useCallback(() => {
    updateCurrentList((list) => {
      const sections = list.sections.map((section) => ({
        ...section,
        items: section.items.map((item) => ({ ...item, isChecked: false })),
      }));
      return { ...list, sections, checkedItems: 0 };
    });
  }, [updateCurrentList]);

  const applyPantryMatch = useCallback(
    (pantryNames: string[]): number => {
      if (!groceryList) return 0;
      updateCurrentList((list) => markHaveIt(list, pantryNames).list);
      return markHaveIt(groceryList, pantryNames).count;
    },
    [groceryList, updateCurrentList]
  );

  const setItemHaveIt = useCallback(
    (itemId: string, haveIt: boolean) => {
      updateCurrentList((list) => ({
        ...list,
        sections: list.sections.map((section) => ({
          ...section,
          items: section.items.map((item) => (item.id === itemId ? { ...item, haveIt } : item)),
        })),
      }));
    },
    [updateCurrentList]
  );

  // Items the pantry already covers are excluded from progress and cost totals.
  const allItems = groceryList?.sections.flatMap((s) => s.items) ?? [];
  const needed = allItems.filter((i) => !i.haveIt);
  const haveItItems = allItems.filter((i) => i.haveIt);
  const checkedCount = needed.filter((i) => i.isChecked).length;
  const totalCount = needed.length;
  const totalCost = needed.reduce((sum, i) => sum + i.estimatedCost, 0);
  const checkedCost = needed.filter((i) => i.isChecked).reduce((sum, i) => sum + i.estimatedCost, 0);

  return (
    <GroceryListContext.Provider
      value={{
        groceryList,
        isConsolidating,
        toggleItemChecked,
        checkAllInSection,
        uncheckAll,
        applyPantryMatch,
        setItemHaveIt,
        addRecipeToList,
        haveItItems,
        haveItCount: haveItItems.length,
        checkedCount,
        totalCount,
        totalCost,
        checkedCost,
      }}
    >
      {children}
    </GroceryListContext.Provider>
  );
}

export function useGroceryList() {
  const context = useContext(GroceryListContext);
  if (!context) throw new Error('useGroceryList must be used within GroceryListProvider');
  return context;
}
