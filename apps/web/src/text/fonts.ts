import caveatBold from './fonts/Caveat-Bold.woff2';
import caveat from './fonts/Caveat-Regular.woff2';
import interBold from './fonts/Inter-Bold.woff2';
import interBoldItalic from './fonts/Inter-BoldItalic.woff2';
import interItalic from './fonts/Inter-Italic.woff2';
import inter from './fonts/Inter-Regular.woff2';
import monoBold from './fonts/JetBrainsMono-Bold.woff2';
import monoBoldItalic from './fonts/JetBrainsMono-BoldItalic.woff2';
import monoItalic from './fonts/JetBrainsMono-Italic.woff2';
import mono from './fonts/JetBrainsMono-Regular.woff2';
import serifBold from './fonts/SourceSerif4-Bold.ttf.woff2';
import serifBoldItalic from './fonts/SourceSerif4-BoldIt.ttf.woff2';
import serifItalic from './fonts/SourceSerif4-It.ttf.woff2';
import serif from './fonts/SourceSerif4-Regular.ttf.woff2';

/** Per em, from the font file. The browser only gives whole pixels, each its own. */
export interface EmMetrics {
  readonly ascent: number;
  readonly descent: number;
}

interface BundledFont {
  readonly metrics: EmMetrics;
  /** What stands in for the letters it lacks, and until it is there. */
  readonly fallback: string;
  readonly regular: string;
  readonly bold: string;
  readonly italic: string;
  readonly boldItalic: string;
}

export const BUNDLED_FONTS: Readonly<Record<string, BundledFont>> = {
  Inter: {
    metrics: { ascent: 1984 / 2048, descent: 494 / 2048 },
    fallback: 'system-ui, sans-serif',
    regular: inter,
    bold: interBold,
    italic: interItalic,
    boldItalic: interBoldItalic,
  },
  'Source Serif 4': {
    metrics: { ascent: 1.036, descent: 0.335 },
    fallback: 'Georgia, serif',
    regular: serif,
    bold: serifBold,
    italic: serifItalic,
    boldItalic: serifBoldItalic,
  },
  'JetBrains Mono': {
    metrics: { ascent: 1.02, descent: 0.3 },
    fallback: 'Menlo, Consolas, monospace',
    regular: mono,
    bold: monoBold,
    italic: monoItalic,
    boldItalic: monoBoldItalic,
  },
  Caveat: {
    metrics: { ascent: 0.96, descent: 0.3 },
    fallback: 'cursive',
    regular: caveat,
    bold: caveatBold,
    // It has no italic, and upright letters are better than sheared ones.
    italic: caveat,
    boldItalic: caveatBold,
  },
};

/**
 * Fonts that come with the system, by the name a document holds, with what is
 * nearest to them where they are missing.
 */
export const SYSTEM_FONTS: Readonly<Record<string, string>> = {
  Helvetica: 'Helvetica, Arial, "Liberation Sans", sans-serif',
  Georgia: 'Georgia, "Times New Roman", "Liberation Serif", serif',
  'Times New Roman': '"Times New Roman", Times, "Liberation Serif", serif',
  'Courier New': '"Courier New", Courier, "Liberation Mono", monospace',
  Impact: 'Impact, Haettenschweiler, "Arial Narrow Bold", sans-serif',
};

/** A font name comes from a document or from the computer, so it is quoted, never trusted. */
const quoted = (name: string): string =>
  `"${name.replace(/\p{Cc}/gu, ' ').replace(/["\\]/g, '\\$&')}"`;

/** The CSS font family for a name. */
export function fontStack(name: string): string {
  const bundled = Object.hasOwn(BUNDLED_FONTS, name) ? BUNDLED_FONTS[name] : undefined;
  if (bundled) return `${quoted(name)}, ${bundled.fallback}`;
  if (Object.hasOwn(SYSTEM_FONTS, name)) return SYSTEM_FONTS[name]!;
  return `${quoted(name)}, system-ui, sans-serif`;
}

/**
 * Loads the bundled fonts, each when something first wants it. They are files of
 * the app itself: nothing here can reach another host.
 */
export class FontLibrary {
  private readonly asked = new Map<string, Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private found: readonly string[] = [];

  /** Families of this computer, once somebody has asked for them. */
  get installed(): readonly string[] {
    return this.found;
  }

  /** Asks for them, where the browser can tell. False when the answer was no. */
  async findInstalled(): Promise<boolean> {
    try {
      const fonts = await window.queryLocalFonts!();
      const names = new Set(fonts.map(({ family }) => family));
      this.found = [...names].sort((a, b) => a.localeCompare(b));
      return true;
    } catch {
      return false;
    }
  }

  /** Told whenever a font has arrived, because text drawn before that looks different. */
  onLoad(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Settles when the font can be drawn with. At once for a system font, and also
   * for one that cannot be loaded: its fallback is used then.
   */
  load(name: string): Promise<void> {
    if (!Object.hasOwn(BUNDLED_FONTS, name)) return Promise.resolve();
    let loading = this.asked.get(name);
    if (!loading) {
      loading = this.fetchAll(name, BUNDLED_FONTS[name]!);
      this.asked.set(name, loading);
    }
    return loading;
  }

  loadAll(): Promise<void> {
    return Promise.all(Object.keys(BUNDLED_FONTS).map((name) => this.load(name))).then(() => {
      // Nothing to hand on.
    });
  }

  private async fetchAll(name: string, font: BundledFont): Promise<void> {
    const face = async (url: string, weight: string, style: string): Promise<void> => {
      const loaded = new FontFace(name, `url(${JSON.stringify(url)})`, { weight, style });
      document.fonts.add(await loaded.load());
    };
    const faces = await Promise.allSettled([
      face(font.regular, '400', 'normal'),
      face(font.bold, '700', 'normal'),
      face(font.italic, '400', 'italic'),
      face(font.boldItalic, '700', 'italic'),
    ]);
    if (faces.some(({ status }) => status === 'fulfilled')) {
      for (const listener of [...this.listeners]) listener();
    }
  }
}

interface LocalFontData {
  readonly family: string;
}
declare global {
  interface Window {
    /** Chromium only. Asks the person for permission. */
    queryLocalFonts?(): Promise<readonly LocalFontData[]>;
  }
}
