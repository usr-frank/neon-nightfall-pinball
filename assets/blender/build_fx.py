"""
Neon Nightfall Pinball: Blender source for the particle atlas.

Run headless from the repo root (Blender 4.2+ / 5.x, Cycles):
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P assets/blender/build_fx.py

Writes public/art/fx-sheet.webp, 1024 x 512, a grid of 128 px cells (see FX_ATLAS in src/render/particles.ts):
    row 0  smoke   8-frame flipbook of one puff billowing out and thinning (Cycles volume, lit from the key light).
                   Normal-blended: RGB = lit smoke, alpha = density.
    row 1  embers  8 lumpy glowing chunks (displaced icospheres, hot core, darker crust).
    row 2  sparks  8 filaments along +x (some bent, one forked), each in the middle 32 px of its cell.
    row 3  arcs    4 electric arcs, 256 x 128 each (two cells), left to right with side branches.
Rows 1-3 are additive sprites, rendered white (tinted at runtime) with a soft glow added in numpy; they are stored
un-premultiplied with alpha = brightness, so they upload and add exactly like the glow sprites.
"""
import math
import os
import random

import bpy
import numpy as np

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'art', 'fx-sheet.webp')
TMP = os.path.join(REPO, 'assets', 'blender', '_fx_tmp')
CELL = 128
COLS, ROWS = 8, 4
KEY = (-0.5, 0.86)  # light from screen top-left (Blender +Y = screen up)


def reset(samples=64):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = 'CYCLES'
    s.cycles.samples = samples
    s.cycles.use_denoising = True
    s.render.film_transparent = True
    s.view_settings.view_transform = 'Standard'
    s.render.resolution_percentage = 100
    world = bpy.data.worlds.new('Black')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0, 0, 0, 1)
    s.world = world
    return s


def ortho_camera(scale, w, h):
    s = bpy.context.scene
    s.render.resolution_x, s.render.resolution_y = w, h
    c = bpy.data.cameras.new('Cam')
    c.type = 'ORTHO'
    c.ortho_scale = scale
    o = bpy.data.objects.new('Cam', c)
    s.collection.objects.link(o)
    o.location = (0, 0, 20)
    s.camera = o


def render_rgba():
    s = bpy.context.scene
    path = os.path.join(TMP, 'r.exr')
    s.render.image_settings.file_format = 'OPEN_EXR'
    s.render.image_settings.color_depth = '32'
    s.render.filepath = path
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path)
    a = np.array(img.pixels[:], dtype=np.float32).reshape(img.size[1], img.size[0], 4)[::-1].copy()
    bpy.data.images.remove(img)
    return a


def emission(name, strength=8.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    e = nt.nodes.new('ShaderNodeEmission')
    e.inputs['Strength'].default_value = strength
    o = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(e.outputs['Emission'], o.inputs['Surface'])
    return m, e


def clear_objects():
    for o in list(bpy.data.objects):
        if o.type != 'CAMERA':
            bpy.data.objects.remove(o, do_unlink=True)


def gauss_blur(a, sigma):
    r = max(1, int(sigma * 3))
    k = np.exp(-(np.arange(-r, r + 1) ** 2) / (2 * sigma * sigma)).astype(np.float32)
    k /= k.sum()
    for ax in (0, 1):
        pad = [(0, 0)] * a.ndim
        pad[ax] = (r, r)
        p = np.pad(a, pad)
        a = sum(np.take(p, np.arange(i, i + a.shape[ax]), axis=ax) * k[i] for i in range(2 * r + 1))
    return a


def glow_sprite(rgba, core=1.0, halo=(2.5, 0.55), wide=(7.0, 0.35)):
    """Emission render -> additive sprite: tight core + two blurred halos, alpha = brightness (un-premultiplied)."""
    lum = rgba[..., :3].max(axis=2) * rgba[..., 3]
    v = lum * core + gauss_blur(lum, halo[0]) * halo[1] + gauss_blur(lum, wide[0]) * wide[1]
    v = 1 - np.exp(-v * 1.4)  # soft clip: the white-hot core saturates, the halo keeps its falloff
    out = np.zeros(rgba.shape, np.float32)
    out[..., 0] = out[..., 1] = out[..., 2] = 1.0
    out[..., 3] = v
    return out


# ------------------------------------------------------------------ smoke flipbook (Cycles volume)

def smoke_frames():
    reset(samples=48)
    ortho_camera(4.0, CELL, CELL)
    bpy.ops.mesh.primitive_cube_add(size=4, location=(0, 0, 0))
    vol = bpy.context.active_object
    m = bpy.data.materials.new('Smoke')
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    pv = nt.nodes.new('ShaderNodeVolumePrincipled')
    pv.inputs['Color'].default_value = (0.8, 0.82, 0.88, 1)
    tc = nt.nodes.new('ShaderNodeTexCoord')
    noise = nt.nodes.new('ShaderNodeTexNoise')
    noise.noise_dimensions = '4D'
    noise.inputs['Scale'].default_value = 1.6
    noise.inputs['Detail'].default_value = 6
    noise.inputs['Roughness'].default_value = 0.6
    # radial falloff: density = noise * smoothstep(radius) - threshold
    length = nt.nodes.new('ShaderNodeVectorMath'); length.operation = 'LENGTH'
    rad = nt.nodes.new('ShaderNodeMapRange')
    rad.inputs['To Min'].default_value, rad.inputs['To Max'].default_value = 1.0, 0.0
    mul = nt.nodes.new('ShaderNodeMath'); mul.operation = 'MULTIPLY'
    sub = nt.nodes.new('ShaderNodeMath'); sub.operation = 'SUBTRACT'; sub.inputs[1].default_value = 0.1
    dens = nt.nodes.new('ShaderNodeMath'); dens.operation = 'MULTIPLY'
    nt.links.new(tc.outputs['Object'], noise.inputs['Vector'])
    nt.links.new(tc.outputs['Object'], length.inputs[0])
    # billowy silhouette: the radius the falloff sees is pushed in and out by the noise
    wob = nt.nodes.new('ShaderNodeMath'); wob.operation = 'MULTIPLY_ADD'
    wob.inputs[1].default_value = -1.1
    nt.links.new(noise.outputs['Fac'], wob.inputs[0])
    nt.links.new(length.outputs['Value'], wob.inputs[2])
    nt.links.new(wob.outputs['Value'], rad.inputs['Value'])
    nt.links.new(noise.outputs['Fac'], mul.inputs[0])
    nt.links.new(rad.outputs['Result'], mul.inputs[1])
    nt.links.new(mul.outputs['Value'], sub.inputs[0])
    nt.links.new(sub.outputs['Value'], dens.inputs[0])
    nt.links.new(dens.outputs['Value'], pv.inputs['Density'])
    nt.links.new(pv.outputs['Volume'], out.inputs['Volume'])
    vol.data.materials.append(m)
    sun = bpy.data.lights.new('Key', 'SUN'); sun.energy = 4.0
    so = bpy.data.objects.new('Key', sun); bpy.context.scene.collection.objects.link(so)
    so.rotation_euler = (math.radians(50), 0, math.atan2(KEY[1], KEY[0]) - math.pi / 2)
    fill = bpy.data.lights.new('Fill', 'SUN'); fill.energy = 0.8; fill.color = (0.6, 0.7, 1.0)
    fo = bpy.data.objects.new('Fill', fill); bpy.context.scene.collection.objects.link(fo)
    fo.rotation_euler = (math.radians(-40), 0, 0)
    frames = []
    for f in range(COLS):
        k = f / (COLS - 1)
        r = 0.55 + 0.7 * k  # the puff grows ... (radius after the noise push, which subtracts ~0.55)
        rad.inputs['From Min'].default_value, rad.inputs['From Max'].default_value = 0.0, r
        dens.inputs[1].default_value = 30.0 * (1 - k) ** 1.4 + 2.0  # ... and thins out
        noise.inputs['W'].default_value = k * 0.9
        frames.append(render_rgba())
    return frames


# ------------------------------------------------------------------ embers (displaced icospheres)

def ember_frames():
    reset(samples=32)
    ortho_camera(2.0, CELL, CELL)
    frames = []
    rng = random.Random(5)
    mat, em = emission('Ember', 6.0)
    # hot core, darker crust: emission strength from the facing ratio (centre of the chunk glows most)
    nt = mat.node_tree
    lw = nt.nodes.new('ShaderNodeLayerWeight')
    lw.inputs['Blend'].default_value = 0.4
    ramp = nt.nodes.new('ShaderNodeMapRange')
    ramp.inputs['To Min'].default_value, ramp.inputs['To Max'].default_value = 1.5, 0.12
    nt.links.new(lw.outputs['Facing'], ramp.inputs['Value'])
    nt.links.new(ramp.outputs['Result'], em.inputs['Strength'])
    for i in range(COLS):
        clear_objects()
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4, radius=0.22 + 0.1 * rng.random())
        o = bpy.context.active_object
        tex = bpy.data.textures.new(f'n{i}', 'CLOUDS')
        tex.noise_scale = 0.18 + 0.1 * rng.random()
        d = o.modifiers.new('d', 'DISPLACE'); d.texture = tex; d.strength = 0.12 + 0.08 * rng.random(); d.mid_level = 0.5
        tex.noise_basis = rng.choice(['BLENDER_ORIGINAL', 'VORONOI_F1', 'ORIGINAL_PERLIN'])
        o.scale = (1.0 + 0.5 * rng.random(), 0.8 + 0.3 * rng.random(), 0.8)
        o.rotation_euler = (rng.random() * 6, rng.random() * 6, rng.random() * 6)
        o.data.materials.append(mat)
        frames.append(glow_sprite(render_rgba(), halo=(2.0, 0.35), wide=(6.0, 0.2)))
    return frames


# ------------------------------------------------------------------ sparks + arcs (bevelled curves)

def curve_object(points, bevel, mat):
    cu = bpy.data.curves.new('c', 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = bevel
    cu.bevel_resolution = 3
    sp = cu.splines.new('POLY')
    sp.points.add(len(points) - 1)
    for p, (x, y, w) in zip(sp.points, points):
        p.co = (x, y, 0, 1)
        p.radius = w
    o = bpy.data.objects.new('c', cu)
    bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(mat)
    return o


def spark_frames():
    reset(samples=24)
    ortho_camera(4.0, CELL, CELL)
    mat, _ = emission('Spark', 10.0)
    rng = random.Random(9)
    frames = []
    for i in range(COLS):
        clear_objects()
        n = 14
        L = 1.4 + 0.5 * rng.random()
        bend = (rng.random() - 0.5) * (0.5 if i % 3 == 0 else 0.15)
        pts = []
        for j in range(n):
            t = j / (n - 1)
            x = -L + 2 * L * t
            y = bend * math.sin(t * math.pi) + (rng.random() - 0.5) * 0.02
            w = (0.25 + 0.75 * t) * (1 - max(0.0, t - 0.85) / 0.15 * 0.7)  # thin tail, fat bright head
            pts.append((x, y, w))
        curve_object(pts, 0.05, mat)
        if i == 5:  # one forked spark
            fx = pts[n // 2][0]
            curve_object([(fx, pts[n // 2][1], 0.5), (fx + 0.6, pts[n // 2][1] + 0.35, 0.3), (fx + 1.0, pts[n // 2][1] + 0.45, 0.1)], 0.035, mat)
        frames.append(glow_sprite(render_rgba(), halo=(1.6, 0.7), wide=(4.5, 0.3)))
    return frames


def jagged(a, b, rough, depth, rng):
    """Midpoint displacement between two 2D points."""
    if depth == 0:
        return [a, b]
    mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
    dx, dy = b[0] - a[0], b[1] - a[1]
    ln = math.hypot(dx, dy)
    off = (rng.random() - 0.5) * rough * ln
    m = (mx - dy / ln * off, my + dx / ln * off)
    return jagged(a, m, rough, depth - 1, rng)[:-1] + jagged(m, b, rough, depth - 1, rng)


def arc_frames():
    reset(samples=24)
    ortho_camera(4.0, CELL * 2, CELL)
    mat, _ = emission('Arc', 9.0)
    rng = random.Random(21)
    frames = []
    for i in range(4):
        clear_objects()
        main = jagged((-1.8, 0.0), (1.8, 0.0), 0.3, 6, rng)
        curve_object([(x, y, 1.0) for x, y in main], 0.03, mat)
        for _ in range(3):  # side branches
            k = rng.randint(len(main) // 5, len(main) * 4 // 5)
            sx, sy = main[k]
            ang = (rng.random() - 0.5) * 1.6 + (0.6 if rng.random() < 0.5 else -0.6)
            ex, ey = sx + math.cos(ang) * 0.6, sy + math.sin(ang) * 0.5
            br = jagged((sx, sy), (ex, ey), 0.4, 4, rng)
            curve_object([(x, y, 0.7 * (1 - j / len(br))) for j, (x, y) in enumerate(br)], 0.022, mat)
        frames.append(glow_sprite(render_rgba(), halo=(2.2, 0.6), wide=(6.0, 0.4)))
    return frames


def save_webp(rgba, path):
    h, w = rgba.shape[:2]
    img = bpy.data.images.new('fx', w, h, alpha=True)
    img.colorspace_settings.name = 'Non-Color'
    img.pixels.foreach_set(np.clip(rgba[::-1], 0, 1).astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = 'WEBP'
    img.save(quality=88)
    bpy.data.images.remove(img)


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def main():
    os.makedirs(TMP, exist_ok=True)
    atlas = np.zeros((ROWS * CELL, COLS * CELL, 4), np.float32)
    for i, f in enumerate(smoke_frames()):
        rgb = f[..., :3] / np.maximum(f[..., 3:4], 1e-4)  # un-premultiply the volume render
        atlas[0:CELL, i * CELL:(i + 1) * CELL, :3] = srgb(rgb)
        atlas[0:CELL, i * CELL:(i + 1) * CELL, 3] = np.clip(f[..., 3], 0, 1)
    for i, f in enumerate(ember_frames()):
        atlas[CELL:2 * CELL, i * CELL:(i + 1) * CELL] = f
    for i, f in enumerate(spark_frames()):
        atlas[2 * CELL:3 * CELL, i * CELL:(i + 1) * CELL] = f
    for i, f in enumerate(arc_frames()):
        atlas[3 * CELL:4 * CELL, i * 2 * CELL:(i + 1) * 2 * CELL] = f
    save_webp(atlas, OUT)
    import shutil
    shutil.rmtree(TMP, ignore_errors=True)
    print('fx atlas written', atlas.shape)


main()
