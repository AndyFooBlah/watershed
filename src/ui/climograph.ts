// A small climograph: daily rain (bars) and sea-level temperature (line)
// through the year, with today marked.

import { seasonal } from '../core/climate.ts';
import type { World } from '../core/world.ts';

export function drawClimograph(cv: HTMLCanvasElement, w: World): void {
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  const css = getComputedStyle(document.documentElement);
  const ink = css.getPropertyValue('--ink-dim').trim() || '#9fb1b8';
  const rainC = css.getPropertyValue('--rain-key').trim() || '#5cc2dc';
  const tempC = css.getPropertyValue('--temp-key').trim() || '#f07a5a';
  const W = cv.width;
  const H = cv.height;
  const padL = 44;
  const padR = 44;
  const padT = 12;
  const padB = 34;
  const pw = W - padL - padR;
  const ph = H - padT - padB;
  ctx.clearRect(0, 0, W, H);
  const c = w.climate;
  const N = 48;
  const rains: number[] = [];
  const temps: number[] = [];
  for (let k = 0; k < N; k++) {
    const s = seasonal(c, ((k + 0.5) / N) * c.yearDays);
    rains.push(s.rain * c.rainMult * (w.weather.drought ? 0 : 1));
    temps.push(s.temp + c.tempOffset);
  }
  const rainMax = Math.max(4, Math.ceil(Math.max(...rains) / 2) * 2);
  const tMin = Math.min(-10, Math.floor(Math.min(...temps) / 10) * 10);
  const tMax = Math.max(30, Math.ceil(Math.max(...temps) / 10) * 10);
  const ty = (t: number) => padT + ph * (1 - (t - tMin) / (tMax - tMin));
  ctx.font = '20px "IBM Plex Mono", monospace';
  ctx.textBaseline = 'middle';

  // Freezing line
  ctx.strokeStyle = ink;
  ctx.globalAlpha = 0.35;
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(padL, ty(0));
  ctx.lineTo(padL + pw, ty(0));
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  // Rain bars
  ctx.fillStyle = rainC;
  ctx.globalAlpha = 0.75;
  const bw = pw / N;
  for (let k = 0; k < N; k++) {
    const h = (rains[k] / rainMax) * ph;
    ctx.fillRect(padL + k * bw + 1, padT + ph - h, bw - 2, h);
  }
  ctx.globalAlpha = 1;

  // Temperature line
  ctx.strokeStyle = tempC;
  ctx.lineWidth = 4;
  ctx.beginPath();
  for (let k = 0; k < N; k++) {
    const x = padL + (k + 0.5) * bw;
    const y = ty(temps[k]);
    if (k === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.lineWidth = 1;

  // Axes labels
  ctx.fillStyle = rainC;
  ctx.textAlign = 'right';
  ctx.fillText(String(rainMax), padL - 6, padT + 4);
  ctx.fillText('0', padL - 6, padT + ph);
  ctx.fillStyle = tempC;
  ctx.textAlign = 'left';
  ctx.fillText(`${tMax}°`, padL + pw + 6, ty(tMax) + 4);
  ctx.fillText('0°', padL + pw + 6, ty(0));
  ctx.fillText(`${tMin}°`, padL + pw + 6, ty(tMin) - 4);

  // Season names
  ctx.fillStyle = ink;
  ctx.textAlign = 'center';
  ctx.font = '19px "IBM Plex Sans", sans-serif';
  for (let s = 0; s < 4; s++) ctx.fillText(c.seasons[s].name, padL + pw * (s / 4 + 0.125), H - padB / 2);

  // Today
  const day = w.dayFloat % c.yearDays;
  const x = padL + (day / c.yearDays) * pw;
  ctx.strokeStyle = '#f0a640';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, padT - 4);
  ctx.lineTo(x, padT + ph + 4);
  ctx.stroke();
  ctx.lineWidth = 1;
}
