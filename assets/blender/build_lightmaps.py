"""
Per-lamp lightmaps for the 3D renderer: Cycles renders the light each lamp throws on the playfield, one lamp at a time
(soft shadows of the rails, posts, bumpers, slings and the core tower, bounce off the metal), seen straight down. At
runtime ThreePinballRenderer blends them by each lamp's live brightness and colour, so the pools get path-traced
shape for the price of a few texture reads.

Output: public/art/lightmaps.webp = 5 tiles of 180 x 320 (2 px per unit, the whole 90 x 160 table) side by side,
3 lamps per tile in R, G, B (no alpha: browsers premultiply it). Values are normalised per lamp to its 99.7th
percentile and stored as sqrt (decode c * c). Channel order (must match CHANNELS in ThreePinballRenderer.ts):
  0-2 zone-0 bumpers, 3-6 zone-1 bumpers, 7-8 slings, 9-10 flasher domes, 11 core tower, 12 rail-crown neon.

Geometry comes from table-layout.json (node assets/tools/export_layout.mjs). Rebuild:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P assets/blender/build_lightmaps.py
"""
import json
import math
import os

import bpy
import numpy as np

ROOT = os.path.dirname(os.path.abspath(__file__))
L = json.load(open(os.path.join(ROOT, 'table-layout.json')))
OUT = os.path.normpath(os.path.join(ROOT, '..', '..', 'public', 'art', 'lightmaps.webp'))
TMP = os.path.join(bpy.app.tempdir or '/tmp', 'nnp_lightmap.exr')
W, H = 90, 160
TW, TH = 180, 320
FLASHERS = [(6.2, 8.6), (83.8, 8.6)]


def P(x, y, z=0.0):
    """Game (x, y down) -> Blender (x, -y, z)."""
    return (x, -y, z)


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 128
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 4
scene.render.resolution_x, scene.render.resolution_y = TW, TH
scene.render.resolution_percentage = 100
scene.render.film_transparent = False
scene.view_settings.view_transform = 'Standard'
scene.render.image_settings.file_format = 'OPEN_EXR'
scene.render.image_settings.color_depth = '32'
world = bpy.data.worlds.new('dark')
world.use_nodes = True
world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.0
scene.world = world

cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
cam.data.type = 'ORTHO'
cam.data.ortho_scale = H
cam.location = P(W / 2, H / 2, 120)
cam.data.clip_end = 400
scene.collection.objects.link(cam)
scene.camera = cam


def material(name, color, metallic=0.0, rough=0.6):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Metallic'].default_value = metallic
    b.inputs['Roughness'].default_value = rough
    return m


def emitter(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    e = nt.nodes.new('ShaderNodeEmission')
    o = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(e.outputs[0], o.inputs[0])
    e.inputs['Strength'].default_value = 0.0
    return m, e


FIELD = material('field', (0.8, 0.8, 0.8), 0, 1)
STEEL = material('steel', (0.7, 0.72, 0.75), 0.8, 0.35)
PLASTIC = material('plastic', (0.75, 0.75, 0.78), 0, 0.4)


def mesh(name, verts, faces, mat):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    scene.collection.objects.link(o)
    return o


def prism(name, pts, h, mat, z0=0.0):
    """Vertical prism over a game-frame polygon."""
    n = len(pts)
    v = [P(x, y, z0) for x, y in pts] + [P(x, y, z0 + h) for x, y in pts]
    f = [list(range(n - 1, -1, -1)), list(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        f.append([i, j, n + j, n + i])
    return mesh(name, v, f, mat)


def box_seg(name, a, b, w, z0, z1, mat):
    dx, dy = b[0] - a[0], b[1] - a[1]
    ln = math.hypot(dx, dy)
    nx, ny = -dy / ln * w / 2, dx / ln * w / 2
    pts = [(a[0] + nx, a[1] + ny), (b[0] + nx, b[1] + ny), (b[0] - nx, b[1] - ny), (a[0] - nx, a[1] - ny)]
    return prism(name, pts, z1 - z0, mat, z0)


def cylinder(name, x, y, r, h, mat, seg=24):
    return prism(name, [(x + r * math.cos(2 * math.pi * k / seg), y + r * math.sin(2 * math.pi * k / seg)) for k in range(seg)], h, mat)


mesh('field', [P(-5, -5), P(W + 5, -5), P(W + 5, H + 5), P(-5, H + 5)], [[3, 2, 1, 0]], FIELD)

# rails + posts (the playfield sides are the cabinet's walls in the game: add them so edge pools stop there)
NEON, NEON_E = emitter('neon')
for li, line in enumerate(L['walls']):
    pts = [(p['x'], p['y']) for i, p in enumerate(line) if i == 0 or math.hypot(p['x'] - line[i - 1]['x'], p['y'] - line[i - 1]['y']) > 1e-3]
    for i in range(len(pts) - 1):
        box_seg(f'rail{li}_{i}', pts[i], pts[i + 1], 1.4, 0, 2.4, STEEL).visible_camera = False
        box_seg(f'neon{li}_{i}', pts[i], pts[i + 1], 0.42, 2.4, 2.5, NEON).visible_camera = False  # its light, not its face
    for i, (x, y) in enumerate(pts):
        bend = 180.0
        if 0 < i < len(pts) - 1:
            a = math.atan2(y - pts[i - 1][1], x - pts[i - 1][0])
            b = math.atan2(pts[i + 1][1] - y, pts[i + 1][0] - x)
            bend = abs((math.degrees(b - a) + 180) % 360 - 180)
        if bend > 25:
            cylinder(f'post{li}_{i}', x, y, 1.0, 2.8, STEEL, 12).visible_camera = False
for side in (0, 1):
    box_seg(f'wall{side}', (-1.5 if side == 0 else W + 1.5, -2), (-1.5 if side == 0 else W + 1.5, H + 2), 3, 0, 9, PLASTIC)

for i, s in enumerate(L['slings']):
    prism(f'sling{i}', [(p['x'], p['y']) for p in s['points']], 2.2, PLASTIC).visible_camera = False

CORE, CORE_E = emitter('core')
prism('core', [(p['x'], p['y']) for p in L['core']['hull']], 6.0, CORE).visible_camera = False
cylinder('scoop', L['lock']['x'], L['lock']['y'], 4.6, 0.8, STEEL).visible_camera = False


def bumpers(z):
    objs = []
    for i, b in enumerate(L['zones'][z]['bumpers']):
        o = cylinder(f'bumper{z}_{i}', b['x'], b['y'], b['r'], 3.2, PLASTIC)
        o.visible_camera = False  # it shades the playfield; its own lit top would set the normalisation
        objs.append(o)
    return objs


ZB = [bumpers(0), bumpers(1)]


def point(name, x, y, z, r):
    d = bpy.data.lights.new(name, 'POINT')
    d.shadow_soft_size = r
    d.energy = 0.0
    o = bpy.data.objects.new(name, d)
    o.location = P(x, y, z)
    scene.collection.objects.link(o)
    return d


# channels: (setup(on), zone whose bumpers stand on the table)
channels = []
for z in (0, 1):
    for b in L['zones'][z]['bumpers']:
        d = point(f'b{z}', b['x'], b['y'], 3.9, 2.6)
        channels.append((d, 'energy', 9000.0, z))
for s in L['slings']:
    a, b = s['face']
    n = s['normal']
    d = point('sling', (a['x'] + b['x']) / 2 + n['x'] * 2.2, (a['y'] + b['y']) / 2 + n['y'] * 2.2, 1.6, 1.8)
    channels.append((d, 'energy', 3000.0, 0))
for (x, y) in FLASHERS:
    d = point('flasher', x, y, 13.0, 2.5)
    channels.append((d, 'energy', 60000.0, 0))
channels.append((CORE_E.inputs['Strength'], 'default_value', 40.0, 0))
channels.append((NEON_E.inputs['Strength'], 'default_value', 60.0, 0))
# normalisation percentile per channel: the core and the rail neon sit right on the playfield, so their near field is
# a thin very bright band; a lower percentile lets that band clip and keeps the wider wash visible
PCT = [99.7] * 11 + [98.0, 96.0]
assert len(channels) == 13, len(channels)

maps = []
for k, (target, attr, value, zone) in enumerate(channels):
    for z in (0, 1):
        for o in ZB[z]:
            o.hide_render = z != zone
    for t, a, _, _ in channels:
        setattr(t, a, 0.0)
    setattr(target, attr, value)
    scene.render.filepath = TMP
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(TMP, check_existing=False)
    px = np.array(img.pixels[:], dtype=np.float32).reshape(TH, TW, 4)[::-1, :, :3].mean(axis=2)
    bpy.data.images.remove(img)
    ref = float(np.percentile(px, PCT[k])) or 1.0
    maps.append(np.sqrt(np.clip(px / ref, 0, 1)))
    print(f'[lightmaps] channel {k}: ref {ref:.4f}')

while len(maps) % 3:
    maps.append(np.zeros((TH, TW), np.float32))
tiles = [np.stack(maps[i:i + 3], axis=2) for i in range(0, len(maps), 3)]
atlas = np.concatenate(tiles, axis=1)  # (TH, 5 * TW, 3), row 0 = far end
out = bpy.data.images.new('lightmaps', atlas.shape[1], atlas.shape[0], alpha=False)
out.colorspace_settings.name = 'Non-Color'
rgba = np.concatenate([atlas, np.ones((*atlas.shape[:2], 1), np.float32)], axis=2)[::-1]
out.pixels.foreach_set(rgba.ravel())
out.file_format = 'WEBP'
out.filepath_raw = OUT
out.save(filepath=OUT, quality=92)  # Image.save writes the data as is (save_render would colour-manage it)
check = bpy.data.images.load(OUT, check_existing=False)
check.colorspace_settings.name = 'Non-Color'
back = np.array(check.pixels[:], dtype=np.float32).reshape(atlas.shape[0], atlas.shape[1], 4)[::-1, :, :3]
print('[lightmaps] round trip max error', float(np.abs(back - atlas).max()), 'mean', float(np.abs(back - atlas).mean()))
print('[lightmaps] wrote', OUT, atlas.shape)
