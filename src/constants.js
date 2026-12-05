// SPDX-License-Identifier: GPL-3.0-or-later
// Single source for every shared value (spec v6, section 4). No value is written twice.

// The product name is a working name. It lives here and in _locales/en/messages.json only.
export const APP_NAME = 'Lector';

export const MIN_CHROME_VERSION = 142;

// 'piper' is the Natural voice, as the person sees it.
export const ENGINES = Object.freeze({ SYSTEM: 'system', PIPER: 'piper' });

// Message types between extension contexts.
export const ACTIONS = Object.freeze({
  PANEL_READY: 'panel-ready',
  READ_REQUEST: 'read-request',
  EXTRACT: 'extract',
  COMMAND: 'command',
});

export const READ_MODES = Object.freeze({ PAGE: 'page', SELECTION: 'selection', HERE: 'here' });

// Keyboard commands declared in the manifest. Four have default keys (Chrome's limit).
export const COMMANDS = Object.freeze({
  READ_PAGE: 'read-page',
  READ_SELECTION: 'read-selection',
  PLAY_PAUSE: 'play-pause',
  NEXT: 'next-sentence',
  PREV: 'prev-sentence',
  REPEAT: 'repeat-sentence',
  READ_HERE: 'read-from-here',
  SLOWER: 'slower',
  FASTER: 'faster',
});

// Commands the service worker forwards to the panel as-is.
export const PANEL_COMMANDS = Object.freeze([
  COMMANDS.PLAY_PAUSE,
  COMMANDS.NEXT,
  COMMANDS.PREV,
  COMMANDS.REPEAT,
  COMMANDS.SLOWER,
  COMMANDS.FASTER,
]);

export const MENU_IDS = Object.freeze({
  SELECTION: 'read-selection',
  HERE: 'read-from-here',
  PAGE: 'read-page',
});

export const FILES = Object.freeze({
  EXTRACTOR: 'extractor.bundle.js',
  SIDEPANEL: 'sidepanel/sidepanel.html',
  WELCOME: 'welcome/welcome.html',
  OPTIONS: 'options/options.html',
  NOTICES: 'THIRD_PARTY_NOTICES.txt',
});

export const EXTRACTOR_GLOBAL = '__reader_extract';

export const STORAGE_KEYS = Object.freeze({
  PREFS: 'prefs',
  DICT_META: 'dictMeta',
  DICT_PREFIX: 'dict:',
  ERRORS: 'errorCodes',
});

export const URLS = Object.freeze({
  SHORTCUTS: 'chrome://extensions/shortcuts',
  ISSUES: 'https://github.com/RobertWalterJ/lector/issues',
  SOURCE: 'https://github.com/RobertWalterJ/lector',
  SECURITY: 'https://github.com/RobertWalterJ/lector/security/policy',
  ACCESSIBILITY: 'https://github.com/RobertWalterJ/lector/blob/main/docs/accessibility.md',
});

// Hosts permitted for network use. Empty in Phase 1: nothing opens a connection.
// Voice files come from Hugging Face. Its download links redirect to its CDN, so the host is
// checked on the final address too. Suffix match: a host must be this domain or a subdomain of it.
export const ALLOWED_HOSTS = Object.freeze(['huggingface.co', 'hf.co']);

export const LIMITS = Object.freeze({
  MAX_TEXT_CHARS: 2_000_000, // extraction size cap (spec 5.1)
  MAX_BLOCKS: 200_000,
  MAX_BLOCK_CHARS: 200_000,
  MAX_SELECTION_CHARS: 200_000,
  MAX_TITLE_CHARS: 300,
  MAX_SOURCE_CHARS: 300,
  MAX_ANCHOR_CHARS: 80,
  MAX_DEPTH: 200, // DOM nesting walked recursively before flattening
  DICT_IMPORT_BYTES: 100 * 1024,
  DICT_ENTRY_CHARS: 200,
  DICT_ITEM_BYTES: 7000, // chrome.storage.sync item limit is 8 KB
  DICT_TOTAL_BYTES: 90 * 1024, // sync total is about 100 KB
  DICT_WARN_BYTES: 75 * 1024,
});

export const CHUNK = Object.freeze({
  SYSTEM_MAX_CHARS: 1000, // longest piece handed to a system voice
});

export const PACING = Object.freeze({
  PARAGRAPH_PAUSE_MS: 300,
  HEADING_PAUSE_MS: 300,
  START_TIMEOUT_MS: 2000, // no 'start' event by then: audio is blocked until a click
  CHARS_PER_SECOND_AT_1X: 15, // for the time-left estimate
});

export const SPEED = Object.freeze({ MIN: 0.75, MAX: 2.0, STEP: 0.05, PRESETS: [0.8, 1.0, 1.2, 1.5, 2.0] });

// ---- Natural voice: Piper voices, run with onnxruntime-web on the processor. Pinned to one commit of
// rhasspy/piper-voices (MIT collection); every file is hash-verified. Each voice has its own licence:
//   Alba          CC BY 4.0, University of Edinburgh (datashare.ed.ac.uk/handle/10283/3270)
//   Jenny (Dioco) the Dioco dataset licence: use and redistribution allowed, commercial use allowed,
//                 and the voice must be credited as "Jenny (Dioco)" (github.com/dioco-group/jenny-tts-dataset)
//   Cori          public domain (LibriVox recordings, brycebeattie.com/files/tts/)
//   Joe           CC0 (github.com/OHF-Voice/voice-datasets; the owners ask to be cited)
// Sizes and hashes are from the repository listing (LFS) and our own hashing of the small files.
const PIPER_COMMIT = 'c10ece1aade47bb51c153c893d14e5bf8e5b7117';
export const PIPER = Object.freeze({
  ENGINE_ID: 'piper',
  BASE_URL: 'https://huggingface.co',
  MODEL_ID: 'rhasspy/piper-voices',
  COMMIT: PIPER_COMMIT,
  CACHE_NAME: `piper-${PIPER_COMMIT.slice(0, 12)}`,
  // Stores of the first Natural voice (329 MB), kept under names starting like this. Deleted when found: nothing uses them.
  LEGACY_CACHE_PREFIX: 'voice-',
  DEFAULT_VOICE: 'alba',
  // Phoneme ids the model is given in one go. Longer text is split, never cut (spec 5.3).
  MAX_IDS: 600,
  // Size to split sentences at before synthesis; the real count is checked as well.
  MAX_CHARS_HINT: 300,
  VOICES: Object.freeze([
    {
      id: 'alba', name: 'Alba', accent: 'scottish', gender: 'female',
      model: Object.freeze({ path: 'en/en_GB/alba/medium/en_GB-alba-medium.onnx', bytes: 63201294, sha256: '401369c4a81d09fdd86c32c5c864440811dbdcc66466cde2d64f7133a66ad03b' }),
      config: Object.freeze({ path: 'en/en_GB/alba/medium/en_GB-alba-medium.onnx.json', bytes: 4888, sha256: 'aa965a2f02ecced632c2694e1fc72bbff6d65f265fab567ca945918c73dd89f4' }),
    },
    {
      id: 'jenny_dioco', name: 'Jenny (Dioco)', accent: 'irish', gender: 'female',
      model: Object.freeze({ path: 'en/en_GB/jenny_dioco/medium/en_GB-jenny_dioco-medium.onnx', bytes: 63201294, sha256: '469c630d209e139dd392a66bf4abde4ab86390a0269c1e47b4e5d7ce81526b01' }),
      config: Object.freeze({ path: 'en/en_GB/jenny_dioco/medium/en_GB-jenny_dioco-medium.onnx.json', bytes: 4895, sha256: 'a9a7a93a317c9a3cb6563e37eb057df9ef09c06188a8a4341b0fcb58cba54dd4' }),
    },
    {
      // Public domain (LibriVox recordings); the voice author's page calls it a UK English female voice.
      id: 'cori', name: 'Cori', accent: 'english', gender: 'female',
      model: Object.freeze({ path: 'en/en_GB/cori/medium/en_GB-cori-medium.onnx', bytes: 63531379, sha256: '1899f98e5fb8310154f3c2973f4b8a929ba7245e722b3d3a85680b833d95f10d' }),
      config: Object.freeze({ path: 'en/en_GB/cori/medium/en_GB-cori-medium.onnx.json', bytes: 4966, sha256: 'e262c16d7f192f69d4edd6b4ef8a5915379e67495fcc402f1ab15eeb33da3d36' }),
    },
    {
      // CC0 (Nabu Casa voice datasets). The dataset documents no gender, so none is shown.
      id: 'joe', name: 'Joe', accent: 'american', gender: null,
      model: Object.freeze({ path: 'en/en_US/joe/medium/en_US-joe-medium.onnx', bytes: 63201294, sha256: '58afce0321b8d9c46d7cdf9c16500cc55a793b4220212dba6b70fb788b3baf06' }),
      config: Object.freeze({ path: 'en/en_US/joe/medium/en_US-joe-medium.onnx.json', bytes: 4794, sha256: '3d6d5410b3795cb1950595247ef8f06190719e6fdbfa3a2356d8ec368e1aad33' }),
    },
  ]),
});

/** Files needed to speak with one Piper voice. */
export const piperFiles = (voiceId) => {
  const v = PIPER.VOICES.find((x) => x.id === voiceId) ?? PIPER.VOICES[0];
  return [v.config, v.model];
};
export const piperSizeMb = (voiceId) => Math.round(piperFiles(voiceId).reduce((n, f) => n + f.bytes, 0) / 1e6);

export const READER = Object.freeze({
  FONTS: {
    atkinson: { family: "'Atkinson Hyperlegible Next', 'Segoe UI', system-ui, sans-serif" },
    system: { family: "system-ui, 'Segoe UI', sans-serif" },
    lexend: { family: "'Lexend', 'Segoe UI', system-ui, sans-serif" },
    opendyslexic: { family: "'OpenDyslexic', 'Segoe UI', system-ui, sans-serif" },
    verdana: { family: "Verdana, 'Segoe UI', sans-serif" },
  },
  BACKGROUNDS: {
    paper: { bg: '#FBF8F1', ink: '#1D2433' },
    mist: { bg: '#EAF1F8', ink: '#1D2433' },
    sage: { bg: '#EDF3EA', ink: '#1D2433' },
    grey: { bg: '#EEEEEE', ink: '#1D2433' },
    white: { bg: '#FFFFFF', ink: '#1D2433' },
    night: { bg: '#14171C', ink: '#DDE2EA' },
  },
  RANGES: {
    size: { min: 14, max: 32, step: 1 },
    spacing: { min: 0.5, max: 2.5, step: 0.1 }, // multiplier on the default letter spacing
    lineHeight: { min: 1.2, max: 2.2, step: 0.05 },
    lineLength: { min: 40, max: 90, step: 1 },
  },
  LETTER_SPACING_BASE: 0.12, // em at spacing multiplier 1
  WORD_SPACING_BASE: 0.16, // em at spacing multiplier 1
  WORD_SPACING_RATIO: 3, // word spacing grows 3x as fast as letter spacing
});

const COMFORT = { size: 18, spacing: 1, lineHeight: 1.5, lineLength: 65, background: 'paper', lineFocus: false };
// Six curated looks. Each sets every display value at once, so one tap is a whole decision.
export const PRESETS = Object.freeze({
  comfort: COMFORT,
  compact: { size: 16, spacing: 0.6, lineHeight: 1.4, lineLength: 75, background: 'mist', lineFocus: false },
  focus: { size: 20, spacing: 1.2, lineHeight: 1.6, lineLength: 55, background: 'paper', lineFocus: true },
  large: { size: 24, spacing: 1.3, lineHeight: 1.6, lineLength: 50, background: 'white', lineFocus: false },
  contrast: { size: 20, spacing: 1.4, lineHeight: 1.6, lineLength: 60, background: 'white', lineFocus: false },
  night: { size: 18, spacing: 1.1, lineHeight: 1.6, lineLength: 60, background: 'night', lineFocus: false },
});

export const PREF_DEFAULTS = Object.freeze({
  ...COMFORT,
  preset: 'comfort',
  font: 'atkinson',
  lineFocus: false,
  wordHighlight: true,
  autoStart: true,
  autoScroll: true,
  paragraphPauseMs: PACING.PARAGRAPH_PAUSE_MS,
  engine: ENGINES.SYSTEM,
  voiceURI: '',
  piperVoice: 'alba',
  speed: 1.0,
  speeds: {}, // speed remembered per voice
  packs: { general: true, planning: false, 'housing-finance': false, 'environment-heritage': false, 'transport-transit': false, 'academic-citations': false },
});

// Design tokens (UX/UI spec section 4). build.mjs turns these into tokens.css.
export const TOKENS = Object.freeze({
  light: {
    'ink-900': '#1D2433',
    'ink-600': '#4A5468',
    'ink-300': '#A9B1C0',
    surface: '#FFFFFF',
    'surface-alt': '#F3F4F7',
    accent: '#2F4FA3',
    'on-accent': '#FFFFFF',
    lamp: '#FFE2A1',
    'lamp-word': '#2F4FA3',
    danger: '#B3261E',
    success: '#2E7D4F',
    border: '#D9DDE5',
    shadow: '0 8px 24px rgba(29, 36, 51, 0.18)',
  },
  dark: {
    'ink-900': '#E6E9F0',
    'ink-600': '#AEB5C2',
    'ink-300': '#5B6475',
    surface: '#171B22',
    'surface-alt': '#20252E',
    accent: '#8FA8F0',
    'on-accent': '#10131A',
    lamp: '#4D3F12',
    'lamp-word': '#F2C95C',
    danger: '#F2B8B5',
    success: '#8FD3A8',
    border: '#2E3440',
    shadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
  },
  scale: {
    'font-caption': '12px',
    'font-body': '14px',
    'font-emphasis': '16px',
    'font-title': '20px',
    'space-1': '4px',
    'space-2': '8px',
    'space-3': '12px',
    'space-4': '16px',
    'space-5': '24px',
    'space-6': '32px',
    'space-7': '48px',
    'radius-control': '8px',
    'radius-sheet': '16px',
    'radius-round': '999px',
    'target-icon': '40px',
    'target-play': '56px',
    'transport-height': '72px',
    'header-height': '48px',
    'motion-highlight': '120ms',
    'motion-sheet': '180ms',
    'motion-toast': '150ms',
  },
});
