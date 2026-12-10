/**
 * The outdated modules as the shell's panel lists them: ids, labels, icons
 * and grouping copied from the old Sidebar (src/components/Sidebar.tsx,
 * deleted 2026-12-10), in the old order, without the two new modules.
 *
 * Static data on purpose: showing the list must not load the old code. The
 * ids are the old app's destinations (its ModuleId union plus 'home'); they
 * must match `LegacyTarget` in src/legacy/LegacyApp.tsx, which the compiler
 * checks where the shell renders LegacyApp.
 */

export type LegacyItemId =
  | 'home'
  | 'persona'
  | 'segments'
  | 'angles'
  | 'hooks'
  | 'script'
  | 'comments'
  | 'product-intelligence'
  | 'autopilot'
  | 'factory2'
  | 'inspiration'
  | 'memory-vault'
  | 'customer-reviews'
  | 'factory-tour';

export interface LegacyItem {
  id: LegacyItemId;
  label: string;
  icon: string;
  /** Shown as a tool nested under the item above it (old subsection look). */
  isSubsection?: boolean;
}

export interface LegacyGroup {
  label: string;
  icon: string;
  items: LegacyItem[];
}

export interface LegacySection {
  /** Empty for the unlabelled Home row. */
  label: string;
  items?: LegacyItem[];
  groups?: LegacyGroup[];
}

export const LEGACY_SECTIONS: LegacySection[] = [
  {
    label: '',
    items: [{ id: 'home', label: 'Home', icon: '🏠' }],
  },
  {
    label: 'Creative',
    groups: [
      {
        label: 'Briefing',
        icon: '📋',
        items: [
          { id: 'autopilot', label: 'The Factory', icon: '🏭' },
          { id: 'factory2', label: 'The Factory V2', icon: '⚡' },
          { id: 'angles', label: 'Concepts & Angles', icon: '💡', isSubsection: true },
          { id: 'script', label: 'Script Writer', icon: '🎬', isSubsection: true },
          { id: 'hooks', label: 'Hooks', icon: '🎤', isSubsection: true },
          { id: 'factory-tour', label: 'Factory Anatomy', icon: '🔍' },
        ],
      },
      {
        label: 'Context Hub',
        icon: '🗂️',
        items: [
          { id: 'customer-reviews', label: 'Customer Reviews', icon: '⭐' },
          { id: 'comments', label: 'Ad Comments', icon: '💬' },
          { id: 'memory-vault', label: 'Memory Vault', icon: '🗃️' },
          { id: 'inspiration', label: 'Inspiration', icon: '📚' },
        ],
      },
    ],
  },
  {
    label: 'Insights',
    items: [
      { id: 'segments', label: 'Segments', icon: '🧩' },
      { id: 'persona', label: 'Personas', icon: '👤' },
      { id: 'product-intelligence', label: 'Product Intel', icon: '💰' },
    ],
  },
];

/** localStorage key for the disclosure's open state. */
export const OUTDATED_OPEN_KEY = 'vx_shell_outdated_open';
