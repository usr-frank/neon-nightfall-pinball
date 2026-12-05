"""
Derive the playfield surface tile (public/art/surface-tile.webp) from a source texture image (e.g. a generated
"dark brushed metal with etched circuit traces" picture). Runs in Blender's bundled Python (it has numpy + image IO):

    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P assets/tools/derive_surface_maps.py -- <source> [out.webp] [mode]

mode: "bright" (default: glowing mask = thin bright lines, e.g. etched traces), "dark" (mask = dark holes / slots,
e.g. vents lit from below), or "wear" (single map: scratches + smudges, written to all three channels).
Current tiles: surface-tile.webp (bright, zone 1 circuit steel), surface-tile-z2.webp (dark, zone 2 heat-sink vents),
surface-wear.webp (wear, the clear coat's scratches and smudges).

Output, 512 x 512, seamless in both directions (half-offset + cross-fade of the seams), channels packed for
src/render/playfieldSurface.ts:
    R = height (normalised luminance, low-passed a touch)  -> brushed-metal normals in the shader
    G = emissive trace mask (thin bright lines: high-pass + threshold) -> traces that glow near lights
    B = albedo detail (luminance around 0.5)                -> subtle grain on the base colour
"""
import os
import sys

import bpy
import numpy as np

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'art', 'surface-tile.webp')
N = 512


def load(path):
    img = bpy.data.images.load(path)
    w, h = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)[::-1]  # top row first
    return px[:, :, :3]


def resize(a, n):
    """Area-average down to n x n (centre square crop first)."""
    h, w = a.shape[:2]
    s = min(h, w)
    a = a[(h - s) // 2:(h - s) // 2 + s, (w - s) // 2:(w - s) // 2 + s]
    idx = (np.arange(n + 1) * s / n).astype(int)
    out = np.zeros((n, n), dtype=np.float32)
    c = np.cumsum(np.cumsum(np.pad(a, ((1, 0), (1, 0))), 0), 1)
    for i in range(n):
        y0, y1 = idx[i], idx[i + 1]
        row = (c[y1, idx[1:]] - c[y0, idx[1:]] - c[y1, idx[:-1]] + c[y0, idx[:-1]])
        out[i] = row / ((y1 - y0) * (idx[1:] - idx[:-1]))
    return out


def blur(a, r):
    """Wrap-around box blur (separable), r px."""
    k = 2 * r + 1
    for axis in (0, 1):
        acc = np.zeros_like(a)
        for d in range(-r, r + 1):
            acc += np.roll(a, d, axis=axis)
        a = acc / k
    return a


def make_seamless(a):
    """Blend the image with a half-offset copy using a weight that hides each copy's seams."""
    n = a.shape[0]
    t = np.abs(np.linspace(-1, 1, n, dtype=np.float32))
    w1 = np.outer(1 - t, 1 - t)  # 1 in the middle, 0 at the edges (original's edges are its seams)
    shifted = np.roll(np.roll(a, n // 2, 0), n // 2, 1)
    w2 = np.roll(np.roll(w1, n // 2, 0), n // 2, 1)
    w1, w2 = w1 ** 1.5, w2 ** 1.5
    return (a * w1 + shifted * w2) / (w1 + w2 + 1e-6)


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if not argv:
        raise SystemExit('usage: ... -- <source image>')
    out_path = os.path.abspath(argv[1]) if len(argv) > 1 else OUT
    mode = argv[2] if len(argv) > 2 else 'bright'
    rgb = load(os.path.abspath(argv[0]))
    lum = rgb[:, :, 0] * 0.2126 + rgb[:, :, 1] * 0.7152 + rgb[:, :, 2] * 0.0722
    lum = make_seamless(resize(lum, N))
    lo, hi = np.percentile(lum, 1), np.percentile(lum, 99.5)
    norm = np.clip((lum - lo) / max(hi - lo, 1e-4), 0, 1)

    if mode == 'wear':
        w = np.clip((norm - np.percentile(norm, 50)) / max(1 - np.percentile(norm, 50), 1e-4), 0, 1) ** 0.8
        out = np.ones((N, N, 4), dtype=np.float32)
        out[:, :, 0] = out[:, :, 1] = out[:, :, 2] = w
        save(out, out_path)
        print('wrote', out_path, 'wear mean', float(w.mean()))
        return
    height = blur(norm, 1)
    # high-pass: thin bright lines and pads, or (dark) holes and slots
    detail = norm - blur(norm, 6) if mode != 'dark' else blur(norm, 6) - norm
    thr = np.percentile(detail, 93)
    traces = np.clip((detail - thr) / max(np.percentile(detail, 99.7) - thr, 1e-4), 0, 1)
    traces = blur(traces, 1) ** 0.8
    albedo = np.clip(0.5 + (norm - norm.mean()) * 0.6, 0, 1)

    out = np.ones((N, N, 4), dtype=np.float32)
    out[:, :, 0], out[:, :, 1], out[:, :, 2] = height, traces, albedo
    save(out, out_path)
    print('wrote', out_path, 'traces coverage', float((traces > 0.3).mean()))


def save(out, out_path):
    img = bpy.data.images.new('surface-tile', N, N, alpha=True)
    img.colorspace_settings.name = 'Non-Color'
    img.pixels[:] = out[::-1].ravel()
    img.file_format = 'WEBP'
    img.filepath_raw = out_path
    img.save(quality=86)  # raw channel data (no view transform); lossy 86 keeps the thin lines and ~1/3 the size


main()
