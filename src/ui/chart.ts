import { h } from './controls';

export interface ChartPath {
  /** Flat [x0, y0, x1, y1, ...] in data coordinates. */
  points: ArrayLike<number>;
  color?: string;
  width?: number;
  dash?: number[];
  closed?: boolean;
  /** Fill colour for closed paths (e.g. translucent cycle area). */
  fill?: string;
}

export interface MiniChartOptions {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  xLabel?: string;
  yLabel?: string;
  /** Grid divisions per axis (default 4). */
  grid?: number;
  /** Optional tick values (data coordinates). When given, grid lines follow the ticks and values are drawn. */
  xTicks?: number[];
  yTicks?: number[];
  /** Small text notes anchored at data coordinates (drawn above the point). */
  annotations?: { x: number; y: number; text: string }[];
  /** Logarithmic y axis (yMin must be > 0). */
  yLog?: boolean;
}

const css = (name: string, fallback: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/**
 * Small HiDPI canvas line chart: static paths (e.g. P-V cycle) + one moving dot.
 * Call `setDot` per frame; it redraws the whole (tiny) canvas without allocations.
 */
export class MiniChart {
  readonly el: HTMLElement;
  private readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly ro: ResizeObserver;
  private paths: ChartPath[] = [];
  private dot: { x: number; y: number; color: string } | null = null;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private pad = { l: 38, r: 12, t: 12, b: 28 };
  private readonly colors = {
    line: css('--line', '#2A353C'),
    axis: css('--line-strong', '#3A4850'),
    text: css('--muted', '#76838C'),
    path: css('--accent-2', '#FFC21A'),
    dot: css('--accent', '#FF7A1A'),
    font: css('--font-mono', 'monospace'),
  };

  constructor(private opts: MiniChartOptions) {
    this.el = h('div', { class: 'chart' });
    this.canvas.setAttribute('role', 'img');
    this.el.append(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.el);
  }

  setBounds(b: Partial<MiniChartOptions>): void {
    this.opts = { ...this.opts, ...b };
    this.draw();
  }

  setPaths(paths: ChartPath[]): void {
    this.paths = paths;
    this.draw();
  }

  /** Move the marker (data coordinates). */
  setDot(x: number, y: number, color?: string): void {
    if (!this.dot) this.dot = { x, y, color: color ?? this.colors.dot };
    this.dot.x = x;
    this.dot.y = y;
    if (color) this.dot.color = color;
    this.draw();
  }

  clearDot(): void {
    this.dot = null;
    this.draw();
  }

  setAriaLabel(label: string): void {
    this.canvas.setAttribute('aria-label', label);
  }

  private resize(): void {
    const w = this.el.clientWidth;
    const hh = this.el.clientHeight;
    if (w < 1 || hh < 1) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = w;
    this.h = hh;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(hh * this.dpr);
    this.draw();
  }

  private px(x: number): number {
    const { xMin, xMax } = this.opts;
    return this.pad.l + ((x - xMin) / (xMax - xMin)) * (this.w - this.pad.l - this.pad.r);
  }
  private py(y: number): number {
    const { yMin, yMax, yLog } = this.opts;
    if (yLog) {
      const lo = Math.log(yMin);
      const f = (Math.log(Math.max(y, yMin * 0.5)) - lo) / (Math.log(yMax) - lo);
      return this.h - this.pad.b - f * (this.h - this.pad.t - this.pad.b);
    }
    return this.h - this.pad.b - ((y - yMin) / (yMax - yMin)) * (this.h - this.pad.t - this.pad.b);
  }

  draw(): void {
    if (!this.w) return;
    const c = this.ctx;
    const { l, r, t, b } = this.pad;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.w, this.h);

    // grid
    const n = this.opts.grid ?? 4;
    const { xTicks, yTicks } = this.opts;
    c.lineWidth = 1;
    c.strokeStyle = this.colors.line;
    c.beginPath();
    for (let i = 0; i <= n; i++) {
      const gx = Math.round(l + ((this.w - l - r) * i) / n) + 0.5;
      const gy = Math.round(t + ((this.h - t - b) * i) / n) + 0.5;
      if (!xTicks) {
        c.moveTo(gx, t);
        c.lineTo(gx, this.h - b);
      }
      if (!yTicks) {
        c.moveTo(l, gy);
        c.lineTo(this.w - r, gy);
      }
    }
    if (xTicks)
      for (const v of xTicks) {
        const gx = Math.round(this.px(v)) + 0.5;
        c.moveTo(gx, t);
        c.lineTo(gx, this.h - b);
      }
    if (yTicks)
      for (const v of yTicks) {
        const gy = Math.round(this.py(v)) + 0.5;
        c.moveTo(l, gy);
        c.lineTo(this.w - r, gy);
      }
    c.stroke();

    // axes
    c.strokeStyle = this.colors.axis;
    c.beginPath();
    c.moveTo(l + 0.5, t);
    c.lineTo(l + 0.5, this.h - b + 0.5);
    c.lineTo(this.w - r, this.h - b + 0.5);
    c.stroke();

    // axis labels
    c.fillStyle = this.colors.text;
    c.font = `10px ${this.colors.font}`;
    c.textAlign = 'right';
    c.textBaseline = 'middle';
    if (this.opts.yLabel) {
      c.save();
      c.translate(10, (t + this.h - b) / 2);
      c.rotate(-Math.PI / 2);
      c.textAlign = 'center';
      c.fillText(this.opts.yLabel, 0, 0);
      c.restore();
    }
    c.textAlign = 'center';
    c.textBaseline = 'alphabetic';
    if (this.opts.xLabel) c.fillText(this.opts.xLabel, (l + this.w - r) / 2, this.h - 6);

    // tick values
    if (xTicks || yTicks) {
      c.fillStyle = this.colors.text;
      c.font = `10px ${this.colors.font}`;
      c.textAlign = 'right';
      c.textBaseline = 'middle';
      for (const v of yTicks ?? []) c.fillText(String(v), l - 4, this.py(v));
      c.textAlign = 'center';
      c.textBaseline = 'top';
      for (const v of xTicks ?? []) c.fillText(String(v), this.px(v), this.h - b + 4);
    }

    // paths (clipped to plot area)
    c.save();
    c.beginPath();
    c.rect(l, t - 2, this.w - l - r + 2, this.h - t - b + 4);
    c.clip();
    for (const p of this.paths) {
      const pts = p.points;
      if (pts.length < 4) continue;
      c.beginPath();
      c.moveTo(this.px(pts[0]), this.py(pts[1]));
      for (let i = 2; i < pts.length; i += 2) c.lineTo(this.px(pts[i]), this.py(pts[i + 1]));
      if (p.closed) c.closePath();
      if (p.fill) {
        c.fillStyle = p.fill;
        c.fill();
      }
      c.lineWidth = p.width ?? 1.75;
      c.strokeStyle = p.color ?? this.colors.path;
      c.setLineDash(p.dash ?? []);
      c.lineJoin = 'round';
      c.stroke();
    }
    c.setLineDash([]);
    c.restore();

    // annotations
    if (this.opts.annotations?.length) {
      c.fillStyle = this.colors.text;
      c.font = `600 10px ${this.colors.font}`;
      c.textAlign = 'center';
      c.textBaseline = 'bottom';
      for (const a of this.opts.annotations) c.fillText(a.text, this.px(a.x), this.py(a.y) - 5);
    }

    // moving dot
    if (this.dot) {
      const x = this.px(this.dot.x);
      const y = this.py(this.dot.y);
      c.fillStyle = this.dot.color;
      c.globalAlpha = 0.25;
      c.beginPath();
      c.arc(x, y, 8, 0, Math.PI * 2);
      c.fill();
      c.globalAlpha = 1;
      c.beginPath();
      c.arc(x, y, 4, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = '#0D1013';
      c.lineWidth = 1.5;
      c.stroke();
    }
  }

  dispose(): void {
    this.ro.disconnect();
    this.el.remove();
  }
}
