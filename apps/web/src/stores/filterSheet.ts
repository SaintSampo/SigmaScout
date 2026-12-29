import { create } from "zustand";

/** Whether the mobile Events filter sheet is open. Filter values live in the URL; keep anything shareable there. */
interface FilterSheetState {
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

export const useFilterSheetStore = create<FilterSheetState>((set) => ({
  isOpen: false,
  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false }),
}));
