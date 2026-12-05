"""
Neon Nightfall Pinball: Blender source for the playfield glass maps.

Run headless from the repo root (Blender 4.2+ / 5.x, Cycles):
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P assets/blender/build_glass.py

Writes into public/art/:
    glass-dust.webp  512 x 512 seamless tile (numpy): R dust specks + lint, G cleaning-cloth swirl scratches,
                     B smudges. The glass shader (src/render/glassSurface.ts) lights each channel only where a
                     live light sits under the glass, so dust glitters around a flashing bumper and is invisible
                     on a dark table, like on a real machine.
    glass-room.webp  180 x 320 (table aspect): the arcade room mirrored in the glass (Cycles), blurred because the
                     eye focuses on the playfield, not on the reflection. Drawn faintly and additively, with a
                     little parallax against the table shake.
"""
import math
import os

import bpy
import numpy as np

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'art')
TMP = os.path.join(REPO, 'assets', 'blender', '_glass_tmp')
TILE = 512
ROOM_W, ROOM_H = 180, 320
SEED = 11


def save_webp(rgb, path, quality=88):
    h, w = rgb.shape[:2]
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=True)
    img.colorspace_settings.name = 'Non-Color'  # values are already display-encoded: write them untouched
    rgba = np.concatenate([np.clip(rgb, 0, 1), np.ones((h, w, 1), np.float32)], axis=2)[::-1]
    img.pixels.foreach_set(rgba.astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = 'WEBP'
    img.save(quality=quality)
    bpy.data.images.remove(img)


# ------------------------------------------------------------------ dust tile (torus distances keep it seamless)

def torus_d2(xx, yy, cx, cy):
    dx = np.abs(xx - cx); dx = np.minimum(dx, TILE - dx)
    dy = np.abs(yy - cy); dy = np.minimum(dy, TILE - dy)
    return dx * dx + dy * dy


def dust_tile():
    rng = np.random.default_rng(SEED)
    yy, xx = np.mgrid[0:TILE, 0:TILE].astype(np.float32)
    dust = np.zeros((TILE, TILE), np.float32)
    # specks: many tiny, a few bigger soft ones
    for _ in range(900):
        cx, cy = rng.uniform(0, TILE, 2)
        r = rng.choice([0.6, 0.8, 1.1, 1.6, 2.4], p=[0.4, 0.3, 0.17, 0.09, 0.04])
        x0, x1 = int(cx - 4 * r), int(cx + 4 * r) + 1
        y0, y1 = int(cy - 4 * r), int(cy + 4 * r) + 1
        ys = np.arange(y0, y1) % TILE
        xs = np.arange(x0, x1) % TILE
        sub = torus_d2(xx[np.ix_(ys, xs)], yy[np.ix_(ys, xs)], cx, cy)
        dust[np.ix_(ys, xs)] = np.maximum(dust[np.ix_(ys, xs)], rng.uniform(0.35, 1.0) * np.exp(-sub / (r * r)))
    # lint: a few short curly fibres
    for _ in range(14):
        x, y = rng.uniform(0, TILE, 2)
        a = rng.uniform(0, 2 * math.pi)
        for _ in range(rng.integers(30, 70)):
            a += rng.normal(0, 0.25)
            x = (x + math.cos(a) * 0.8) % TILE
            y = (y + math.sin(a) * 0.8) % TILE
            dust[int(y), int(x)] = max(dust[int(y), int(x)], 0.55)
    # scratches: cleaning-cloth swirls (arcs of big circles), hairline thin
    scratch = np.zeros((TILE, TILE), np.float32)
    for _ in range(55):
        cx, cy = rng.uniform(0, TILE, 2)
        R = rng.uniform(60, 420)
        a0 = rng.uniform(0, 2 * math.pi)
        span = rng.uniform(0.08, 0.5)
        n = int(R * span * 1.5) + 2
        w = rng.uniform(0.3, 0.9)
        for t in np.linspace(a0, a0 + span, n):
            x = (cx + R * math.cos(t)) % TILE
            y = (cy + R * math.sin(t)) % TILE
            fade = math.sin((t - a0) / span * math.pi)  # scratches taper at both ends
            ix, iy = int(x), int(y)
            scratch[iy, ix] = max(scratch[iy, ix], w * fade)
    k = np.array([0.25, 0.5, 0.25], np.float32)
    for ax in (0, 1):  # soften to ~1.5 px lines
        scratch = sum(np.roll(scratch, s, axis=ax) * k[s + 1] for s in (-1, 0, 1))
    scratch = np.clip(scratch * 2.2, 0, 1)
    # smudges: soft blobs with a faint fingerprint ridge pattern
    smudge = np.zeros((TILE, TILE), np.float32)
    for _ in range(10):
        cx, cy = rng.uniform(0, TILE, 2)
        r = rng.uniform(14, 40)
        d2 = torus_d2(xx, yy, cx, cy)
        ridges = 0.6 + 0.4 * np.sin(np.sqrt(d2) * rng.uniform(1.1, 1.6))
        smudge += rng.uniform(0.4, 0.9) * np.exp(-d2 / (r * r)) * ridges
    return np.stack([np.clip(dust, 0, 1), scratch, np.clip(smudge, 0, 1)], axis=2)


# ------------------------------------------------------------------ room reflection (Cycles)

def glow(name, color, strength):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    e = nt.nodes.new('ShaderNodeEmission')
    e.inputs['Color'].default_value = (*color, 1)
    e.inputs['Strength'].default_value = strength
    o = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(e.outputs['Emission'], o.inputs['Surface'])
    return m


def dark(name, v=0.02):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (v, v, v * 1.2, 1)
    p.inputs['Roughness'].default_value = 0.7
    return m


def add(prim, name, loc, scale, material, rot=(0, 0, 0), **kw):
    getattr(bpy.ops.mesh, prim)(location=loc, rotation=rot, **kw)
    o = bpy.context.active_object
    o.name = name
    o.scale = scale
    o.data.materials.append(material)
    return o


def room_render(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = 'CYCLES'
    s.cycles.samples = 128
    s.cycles.use_denoising = True
    s.view_settings.view_transform = 'Standard'
    s.render.resolution_x, s.render.resolution_y = ROOM_W, ROOM_H
    world = bpy.data.worlds.new('Night')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.004, 0.004, 0.008, 1)
    s.world = world
    # an arcade at night, as the glass mirrors it: the ceiling above the cabinet and the wall behind the player.
    # Camera at the glass looking up and back (metres; the image is blurred afterwards anyway).
    walls = dark('Walls', 0.015)
    add('primitive_cube_add', 'Room', (0, 0, 2.5), (12, 12, 5.2), walls, size=1)
    # two long ceiling light strips running away from the player, slightly diagonal
    add('primitive_cube_add', 'StripA', (-1.2, 0.5, 4.9), (0.12, 7.0, 0.05), glow('StripM', (0.85, 0.9, 1.0), 6), rot=(0, 0, 0.18), size=1)
    add('primitive_cube_add', 'StripB', (1.6, 0.0, 4.9), (0.12, 7.0, 0.05), glow('StripM2', (0.85, 0.9, 1.0), 3), rot=(0, 0, 0.18), size=1)
    # neon on the wall behind the player: a magenta ring and a cyan bar (an arcade sign), a red exit lamp
    add('primitive_torus_add', 'NeonRing', (2.6, -5.9, 2.9), (1, 1, 1), glow('Ring', (1.0, 0.17, 0.84), 25),
        rot=(math.pi / 2, 0, 0), major_radius=0.45, minor_radius=0.035)
    add('primitive_cube_add', 'NeonBar', (-2.2, -5.9, 3.1), (1.4, 0.03, 0.06), glow('Bar', (0.1, 0.94, 1.0), 25), size=1)
    add('primitive_cube_add', 'Exit', (-3.6, -5.9, 3.6), (0.4, 0.03, 0.16), glow('Exit', (1.0, 0.12, 0.08), 8), size=1)
    # neighbouring cabinets' screens glowing on the side walls
    add('primitive_cube_add', 'CabL', (-5.9, -2.0, 1.6), (0.03, 0.9, 0.7), glow('CabLm', (0.25, 0.35, 1.0), 3), size=1)
    add('primitive_cube_add', 'CabR', (5.9, -1.0, 1.6), (0.03, 0.9, 0.7), glow('CabRm', (0.9, 0.4, 1.0), 3), size=1)
    # the player, leaning over the cabinet: a dark silhouette blocking the reflection near the bottom centre
    add('primitive_uv_sphere_add', 'Head', (0, -0.9, 1.75), (0.13, 0.15, 0.17), dark('Player', 0.005))
    add('primitive_cube_add', 'Body', (0, -1.15, 1.25), (0.55, 0.3, 0.8), dark('Player2', 0.005), size=1)
    cam = bpy.data.cameras.new('Cam')
    cam.lens = 14
    cam.sensor_width = 36
    co = bpy.data.objects.new('Cam', cam)
    s.collection.objects.link(co)
    co.location = (0, 0.4, 0.95)
    co.rotation_euler = (math.radians(118), 0, math.radians(180))  # up and back toward the player
    s.camera = co
    s.render.image_settings.file_format = 'OPEN_EXR'
    s.render.image_settings.color_depth = '32'
    s.render.filepath = path
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path)
    a = np.array(img.pixels[:], dtype=np.float32).reshape(img.size[1], img.size[0], 4)[::-1][..., :3]
    bpy.data.images.remove(img)
    return a


def gauss_blur(a, sigma):
    r = int(sigma * 3)
    k = np.exp(-(np.arange(-r, r + 1) ** 2) / (2 * sigma * sigma)).astype(np.float32)
    k /= k.sum()
    for ax in (0, 1):
        pad = [(0, 0)] * a.ndim
        pad[ax] = (r, r)
        p = np.pad(a, pad, mode='edge')
        a = sum(np.take(p, np.arange(i, i + a.shape[ax]), axis=ax) * k[i] for i in range(2 * r + 1))
    return a


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def main():
    os.makedirs(TMP, exist_ok=True)
    save_webp(dust_tile(), os.path.join(OUT, 'glass-dust.webp'), quality=90)
    room = room_render(os.path.join(TMP, 'room.exr'))
    room = gauss_blur(room, 3.0)
    print('room peak', float(room.max()), 'mean', float(room.mean()))
    save_webp(srgb(room / max(1.0, float(np.percentile(room, 99.7)))), os.path.join(OUT, 'glass-room.webp'), quality=85)
    import shutil
    shutil.rmtree(TMP, ignore_errors=True)


main()
