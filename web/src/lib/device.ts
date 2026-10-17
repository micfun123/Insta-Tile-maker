export const isTouchDevice = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
export const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const dpr = () => (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
export const isMobile = () => isTouchDevice() && Math.min(window.innerWidth, window.innerHeight) < 820;
