import './zugzwang.css';
import type { Theme, ThemeColors } from '../types';

// The look of Zugzwang, a self-hosted chess site by the contributor of this
// theme: warm graphite in the dark, where the board is the brightest thing on
// the screen, and white panels on paper in the light. The board and piece
// pickers stay.
const shared: Pick<ThemeColors, 'arrows' | 'focus'> = {
  arrows: { green: '#15781B', red: '#882020', blue: '#003088', yellow: '#e68f00' },
  // Zugzwang's gold, for stars and badges. Its focus rings are green: see zugzwang.css.
  focus: { 50: '#fdf7e6', 100: '#faecc4', 300: '#f2cf73', 500: '#e9b73e', 600: '#be8712', 700: '#8a6512' },
};

/** Zugzwang's green, darkened until white text on it reads (4.5:1). */
const BUTTON = { '--zz-button': '#4f822b', '--zz-button-hover': '#467526', '--zz-button-edge': '#3a6120' };

const zugzwang: Theme = {
  id: 'zugzwang',
  name: 'Zugzwang',
  // The dark scheme: the light one would look like Classic's card.
  preview: { page: '#191816', surface: '#32302d', accent: '#81b64c', boardLight: '#ebecd0', boardDark: '#739552' },
  colors: {
    light: {
      ...shared,
      pageBg: '#f2f1ed',
      pageFg: '#1c1b19',
      neutral: {
        50: '#f6f5f2', 100: '#ebe9e5', 200: '#dedbd5', 300: '#aaa59d', 400: '#726e67', 500: '#66625c',
        600: '#524f4a', 700: '#3f3d39', 800: '#2c2a27', 900: '#1c1b19', 950: '#141312',
      },
      ink: { 700: '#3f3d39', 800: '#2c2a27', 900: '#1c1b19' },
      brand: { 50: '#eef5e6', 100: '#dcebcb', 300: '#a5cb80', 400: '#68a038', 500: '#4a7a26', 600: '#426d22', 700: '#365a1c' },
      panel: '#f2f1ed',
      // Light, unlike other themes: zugzwang.css turns the white text on it dark.
      nav: '#f9f8f6',
      hero: '#33402a',
    },
    dark: {
      ...shared,
      pageBg: '#191816',
      pageFg: '#f2f1ee',
      neutral: {
        50: '#f2f1ee', 100: '#e4e2dd', 200: '#cfccc6', 300: '#b7b3ac', 400: '#a39f98', 500: '#7d7972',
        600: '#464440', 700: '#32302d', 800: '#262522', 900: '#1e1d1b', 950: '#191816',
      },
      ink: { 700: '#32302d', 800: '#2b2a27', 900: '#191816' },
      brand: { 50: '#eef5e6', 100: '#dcebcb', 300: '#a9d080', 400: '#81b64c', 500: '#6fa344', 600: '#5b8a37', 700: '#4a712c' },
      panel: '#262522',
      nav: '#1f1e1c',
      hero: '#33402a',
    },
  },
  shape: {
    // Geist has Latin and Cyrillic; Arabic falls through to the system's own face.
    fontSans: `'Geist', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Arabic', Tahoma, Arial, sans-serif`,
    // Numbers are set in Geist with even widths, not in a typewriter face.
    fontMono: `'Geist', ui-monospace, SFMono-Regular, Consolas, monospace`,
    radiusScale: 1.35,
    bodySize: '14px',
    bodyLeading: '1.5',
    text: {
      xs: ['0.75rem', '1.05rem'],
      sm: ['0.875rem', '1.25rem'],
      base: ['0.9375rem', '1.4rem'],
      lg: ['1.0625rem', '1.5rem'],
      xl: ['1.25rem', '1.65rem'],
      '2xl': ['1.5rem', '1.9rem'],
      '3xl': ['1.875rem', '2.25rem'],
      '4xl': ['2.25rem', '2.5rem'],
    },
    // Not `none`: Tailwind lists these beside its focus rings, where `none` is invalid.
    shadowSoft: '0 0 #0000',
    shadowLift: '0 12px 40px -12px rgb(0 0 0 / 0.35), 0 0 0 1px var(--zz-hairline)',
    shadowBoard: '0 0 #0000',
    shadowGlow: '0 0 0 2px rgb(var(--brand-400) / 0.45)',
  },
  credits: [{ text: 'Geist font by Vercel, SIL OFL 1.1', url: 'https://github.com/vercel/geist-font' }],
  vars: {
    light: {
      ...BUTTON,
      '--zz-hairline': 'rgb(0 0 0 / 0.07)',
      '--zz-fill': 'rgb(0 0 0 / 0.07)',
      '--zz-fill-hover': 'rgb(0 0 0 / 0.12)',
      '--zz-nav-ink': '#1c1b19',
      '--zz-nav-muted': '#66625c',
      '--zz-nav-active': 'rgb(0 0 0 / 0.07)',
      '--zz-nav-menu': '#ffffff',
    },
    dark: {
      ...BUTTON,
      '--zz-hairline': 'rgb(255 255 255 / 0.07)',
      '--zz-fill': 'rgb(255 255 255 / 0.09)',
      '--zz-fill-hover': 'rgb(255 255 255 / 0.15)',
      '--zz-nav-ink': '#f2f1ee',
      '--zz-nav-muted': '#a8a49d',
      '--zz-nav-active': 'rgb(255 255 255 / 0.08)',
      '--zz-nav-menu': '#262522',
    },
  },
};

export default zugzwang;
