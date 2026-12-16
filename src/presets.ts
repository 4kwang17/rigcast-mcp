export interface Placement {
  height: number;        // fraction of canvas height the visible (cropped) character takes
  crop: number;          // fraction of the character kept, measured from the top (1 = full body, 0.55 = bust)
  anchorX: 'left' | 'center' | 'right';
  anchorY: 'top' | 'center' | 'bottom';
  marginX?: number;      // fraction of canvas width
  marginY?: number;      // fraction of canvas height
  offsetX?: number;      // fraction of canvas width, applied after anchoring
  offsetY?: number;
  maxWidth?: number;     // cap: character width <= maxWidth * canvas width
  zoom?: number;         // extra multiplier on the fitted scale
}

export interface Preset { width: number; height: number; description: string; placement: Placement }

export const PRESETS: Record<string, Preset> = {
  'shorts-full': {
    width: 1080, height: 1920, description: '9:16 full frame, whole character standing at the bottom',
    placement: { height: 0.9, crop: 1, anchorX: 'center', anchorY: 'bottom', marginY: 0.03, maxWidth: 0.95 },
  },
  'shorts-bust': {
    width: 1080, height: 1920, description: '9:16 full frame, bust-up host cut off by the bottom edge',
    placement: { height: 0.6, crop: 0.58, anchorX: 'center', anchorY: 'bottom', marginY: 0, maxWidth: 1.15 },
  },
  'wipe-right': {
    width: 1080, height: 1920, description: '9:16 frame, small bust-up host in the bottom-right corner ("wipe")',
    placement: { height: 0.34, crop: 0.58, anchorX: 'right', anchorY: 'bottom', marginX: 0.02, marginY: 0, maxWidth: 0.6 },
  },
  'wipe-left': {
    width: 1080, height: 1920, description: '9:16 frame, small bust-up host in the bottom-left corner',
    placement: { height: 0.34, crop: 0.58, anchorX: 'left', anchorY: 'bottom', marginX: 0.02, marginY: 0, maxWidth: 0.6 },
  },
  'wipe-tile': {
    width: 720, height: 960, description: '3:4 tile with just the bust-up host, to place anywhere in an editor',
    placement: { height: 0.97, crop: 0.58, anchorX: 'center', anchorY: 'bottom', marginY: 0, maxWidth: 1.1 },
  },
  'square': {
    width: 1080, height: 1080, description: '1:1 frame, bust-up host centred',
    placement: { height: 0.95, crop: 0.58, anchorX: 'center', anchorY: 'bottom', marginY: 0, maxWidth: 1.1 },
  },
};

export function resolveFrame(preset: string | undefined, width?: number, height?: number, override?: Partial<Placement>): { width: number; height: number; placement: Placement; preset: string } {
  const name = preset || 'shorts-bust';
  const p = PRESETS[name];
  if (!p) throw new Error(`unknown preset "${preset}" (have: ${Object.keys(PRESETS).join(', ')})`);
  const w = width ?? p.width, h = height ?? p.height;
  if (w % 2 || h % 2) throw new Error('width and height must be even numbers');
  if (w < 64 || h < 64 || w > 4096 || h > 4096) throw new Error('width/height must be between 64 and 4096');
  return { width: w, height: h, placement: { ...p.placement, ...(override || {}) }, preset: name };
}
