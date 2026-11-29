/**
 * The cursor's wake for the GPU sculpture (particle-sculpture-gpu.ts): a
 * coarse grid of velocities, in canvas pixels, that spreads to its neighbours
 * and fades like water. It is small, so it stays on the CPU and is uploaded to
 * the GPU as a texture each frame it is alive.
 *
 * The numbers match the CPU engine's wake (particle-sculpture.ts) exactly.
 */

export const CELL = 16;

export function createWake() {
  let cols = 1;
  let rows = 1;
  let fieldX = new Float32Array(1);
  let fieldY = new Float32Array(1);
  let spareX = new Float32Array(1);
  let spareY = new Float32Array(1);
  /** Interleaved x, y for upload. */
  let packed = new Float32Array(2);
  let live = false;

  return {
    get cols() {
      return cols;
    },
    get rows() {
      return rows;
    },
    get live() {
      return live;
    },
    resize(width: number, height: number) {
      cols = Math.max(1, Math.ceil(width / CELL));
      rows = Math.max(1, Math.ceil(height / CELL));
      fieldX = new Float32Array(cols * rows);
      fieldY = new Float32Array(cols * rows);
      spareX = new Float32Array(cols * rows);
      spareY = new Float32Array(cols * rows);
      packed = new Float32Array(cols * rows * 2);
      live = false;
    },

    /** Something moved from a to b (canvas pixels) in `seconds`: it pushes the water along its path and parts it to either side. */
    stir(ax: number, ay: number, bx: number, by: number, seconds: number, strength: number) {
      const dx = bx - ax;
      const dy = by - ay;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance < 0.5 || seconds <= 0) return;
      const speed = Math.min(2600, distance / seconds) * strength;
      const tx = dx / distance;
      const ty = dy / distance;
      const reach = 5.2;
      const sigma2 = 2 * 2.1 * 2.1;
      const steps = Math.ceil(distance / (CELL * 0.5));
      for (let step = 0; step <= steps; step += 1) {
        const x = (ax + (dx * step) / steps) / CELL;
        const y = (ay + (dy * step) / steps) / CELL;
        for (let row = Math.max(0, Math.floor(y - reach)); row <= Math.min(rows - 1, Math.ceil(y + reach)); row += 1) {
          for (let col = Math.max(0, Math.floor(x - reach)); col <= Math.min(cols - 1, Math.ceil(x + reach)); col += 1) {
            const ox = col + 0.5 - x;
            const oy = row + 0.5 - y;
            const d2 = ox * ox + oy * oy;
            if (d2 >= reach * reach) continue;
            const w = Math.exp(-d2 / sigma2) * 0.45;
            // Along the path, and out to whichever side the cell is on.
            const side = ox * -ty + oy * tx > 0 ? 1 : -1;
            const vx = tx * speed + -ty * side * speed * 0.24;
            const vy = ty * speed + tx * side * speed * 0.24;
            const cell = row * cols + col;
            fieldX[cell] += (vx - fieldX[cell]) * w;
            fieldY[cell] += (vy - fieldY[cell]) * w;
          }
        }
      }
      live = true;
    },

    /** Fades the wake and lets it spread to its neighbours. */
    settle(seconds: number) {
      if (!live) return;
      const fade = Math.exp(-seconds * 1.15);
      const spread = Math.min(0.5, seconds * 12);
      let energy = 0;
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          const cell = row * cols + col;
          const l = col > 0 ? cell - 1 : cell;
          const r = col < cols - 1 ? cell + 1 : cell;
          const t = row > 0 ? cell - cols : cell;
          const b = row < rows - 1 ? cell + cols : cell;
          const ax = (fieldX[l] + fieldX[r] + fieldX[t] + fieldX[b]) * 0.25;
          const ay = (fieldY[l] + fieldY[r] + fieldY[t] + fieldY[b]) * 0.25;
          const nx = (fieldX[cell] + (ax - fieldX[cell]) * spread) * fade;
          const ny = (fieldY[cell] + (ay - fieldY[cell]) * spread) * fade;
          spareX[cell] = nx;
          spareY[cell] = ny;
          energy += Math.abs(nx) + Math.abs(ny);
        }
      }
      [fieldX, spareX] = [spareX, fieldX];
      [fieldY, spareY] = [spareY, fieldY];
      live = energy > 2;
      if (!live) {
        fieldX.fill(0);
        fieldY.fill(0);
      }
    },

    /** The wake as interleaved x, y, ready to upload. */
    pack() {
      for (let cell = 0; cell < fieldX.length; cell += 1) {
        packed[cell * 2] = fieldX[cell];
        packed[cell * 2 + 1] = fieldY[cell];
      }
      return packed;
    },
  };
}
