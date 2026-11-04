/**
 * True in development and in test builds made with VITE_DESIGN_PREVIEW=1 (vite.config.ts).
 * Release builds replace it with false, so the design preview route is left out.
 */
declare const __DESIGN_PREVIEW__: boolean
