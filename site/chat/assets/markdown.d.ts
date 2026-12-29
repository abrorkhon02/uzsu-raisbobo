/** A node of the tree the page draws. */
export interface TreeNode {
  tag: string;
  attrs?: Record<string, string>;
  children?: (TreeNode | string)[];
}

/** Openers (a heading of the first two levels, a paragraph all in bold) and ready nodes, in the order of the text. */
export function tableBudget(): { cells: number };
export function readBlocks(markdown: string, budget?: { cells: number }): ({ opener: string; node?: undefined } | { node: TreeNode; opener?: undefined })[];
