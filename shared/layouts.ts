// Page layouts, shared by the server (auto-build, later PDF export) and the editor.
// Rectangles are fractions of the trimmed page (0..1). "fit" shows the whole photo inside
// the rectangle; "fill" crops the photo to cover it.

export interface SlotRect { x: number; y: number; w: number; h: number }
export interface Layout {
  id: string;
  slots: SlotRect[];
  fit: 'fit' | 'fill';
  captionAllowed: boolean;
}

const M = 0.08; // white margin around single photos

export const LAYOUTS: Record<string, Layout> = {
  'single-fit': { id: 'single-fit', fit: 'fit', captionAllowed: true, slots: [{ x: M, y: M, w: 1 - 2 * M, h: 1 - 2 * M }] },
  'single-fill': { id: 'single-fill', fit: 'fill', captionAllowed: false, slots: [{ x: 0, y: 0, w: 1, h: 1 }] },
};

export const DEFAULT_LAYOUT = 'single-fit';
