"""
Neon Nightfall Pinball: Blender source for the baked table hardware (rails, posts) and its ambient occlusion.

Run headless from the repo root (Blender 4.2+ / 5.x, Cycles), after `node assets/tools/export_layout.mjs` whenever the
table geometry changes:
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P assets/blender/build_table.py

Models from assets/blender/table-layout.json (the game's TableStaticLayout) and writes into public/art/:
    table-rails.webp       900 x 1600 (10 px per world unit, the whole 90 x 160 table): the steel rails along every wall
                           polyline (gunmetal flanks, satin crown, an LED channel the renderer's neon strip sits in) and
                           chrome posts at their ends and sharp corners, lit by the cabinet key light (straight alpha).
    table-rails-maps.webp  R, G = normal x / y (y up the table), B = gloss: lit live by litParts.ts like the hero parts.
    table-ao.webp          450 x 800: white with alpha = occlusion of the playfield by every static raised part (rails,
                           posts, slings, the core tower, the scoop lip): sky occlusion + the key light's cast shadow.
                           Replaces the canvas-baked AO of the playfield shader.
Bumpers (they differ per zone), flippers and the plunger (they move) are left out: they carry their own shadows.
"""
import json
import math
import os
import shutil
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_hero as hero  # noqa: E402  (materials with beauty / normal / data modes, render + pack helpers)

REPO = hero.REPO
OUT = hero.OUT
TMP = os.path.join(REPO, 'assets', 'blender', '_table_tmp')
hero.TMP = TMP
L = json.load(open(os.path.join(REPO, 'assets', 'blender', 'table-layout.json')))
TW, TH = L['width'], L['height']
PPU = 10
RAIL_W, RAIL_H = 2.4, 1.4


def B(x, y):
    """World (x right, y down; table origin top left) -> Blender (centred, y up)."""
    return (x - TW / 2, -(y - TH / 2))


def profile():
    """Rail cross-section (x across, y up): straight flanks and a rounded crown (the renderer's neon tube rides on it)."""
    w, h, r = RAIL_W / 2, RAIL_H, 0.55
    pts = [(-w, 0)]
    for i in range(9):  # left shoulder
        a = math.pi - (math.pi / 2) * i / 8
        pts.append((-w + r + r * math.cos(a), h - r + r * math.sin(a)))
    for i in range(1, 9):  # right shoulder
        a = math.pi / 2 - (math.pi / 2) * i / 8
        pts.append((w - r + r * math.cos(a), h - r + r * math.sin(a)))
    pts.append((w, 0))
    cu = bpy.data.curves.new('RailProfile', 'CURVE')
    cu.dimensions = '2D'
    sp = cu.splines.new('POLY')
    sp.points.add(len(pts) - 1)
    for p, (x, y) in zip(sp.points, pts):
        p.co = (x, y, 0, 1)
    o = bpy.data.objects.new('RailProfile', cu)
    bpy.context.scene.collection.objects.link(o)
    o.hide_render = True
    return o


def table_lights():
    """The hero rig is sized for one part: give the whole table a broad overhead strip (a highlight band along every
    rail crown) and a cool kicker from the drain end, on top of the key sun."""
    s = bpy.context.scene
    soft = s.objects['soft']
    soft.data.energy, soft.data.size = 60000, 70
    soft.location = (0, 40, 70)
    soft.rotation_euler = hero.vec_to_euler((0, -40, -70))
    k = bpy.data.lights.new('kicker', 'AREA')
    k.energy, k.size, k.color = 14000, 60, (0.7, 0.85, 1.0)
    o = bpy.data.objects.new('kicker', k)
    s.collection.objects.link(o)
    o.location = (0, -110, 35)
    o.rotation_euler = hero.vec_to_euler((0, 110, -35))
    s.objects['key'].data.angle = math.radians(6)


def rail(name, line, prof, mat):
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '3D'
    cu.twist_mode = 'Z_UP'
    cu.bevel_mode = 'OBJECT'
    cu.bevel_object = prof
    cu.use_fill_caps = True
    sp = cu.splines.new('POLY')
    sp.points.add(len(line) - 1)
    for p, q in zip(sp.points, line):
        p.co = (*B(q['x'], q['y']), 0, 1)
    o = bpy.data.objects.new(name, cu)
    bpy.context.scene.collection.objects.link(o)
    cu.materials.append(mat)
    return o


def corners(line):
    """Ends and sharp bends (> 25 degrees) of a polyline: where the posts go."""
    out = [line[0], line[-1]]
    for a, b, c in zip(line, line[1:], line[2:]):
        u = (b['x'] - a['x'], b['y'] - a['y'])
        v = (c['x'] - b['x'], c['y'] - b['y'])
        cosang = (u[0] * v[0] + u[1] * v[1]) / (math.hypot(*u) * math.hypot(*v) + 1e-9)
        if cosang < math.cos(math.radians(25)):
            out.append(b)
    return out


def post(x, y):
    """A chrome post: steel collar, domed chrome cap, a dark screw slot."""
    bx, by = B(x, y)
    hero.cylinder(bx, by, RAIL_H / 2 + 0.1, 1.5, RAIL_H + 0.2, hero.MAT['steel'], 40)
    hero.torus(bx, by, RAIL_H + 0.2, 1.12, 0.3, hero.MAT['chrome'], 0.7)
    hero.sphere(bx, by, RAIL_H + 0.2, 0.95, hero.MAT['chrome'], 0.6)
    hero.box('slot', bx, by, 1.0, 0.16, 0.14, RAIL_H + 0.2 + 0.55, hero.MAT['dark'], bevel=0.02)


def occluders():
    """Static raised parts that only cast occlusion (never drawn from this file)."""
    objs = []
    for sl in L['slings']:
        objs.append(hero.poly_curve('sling', [B(p['x'], p['y']) for p in sl['points']], extrude=0.6, z=0.6, mat=hero.MAT['gun']))
    core = L['core']
    objs.append(hero.poly_curve('core', [B(p['x'], p['y']) for p in core['hull']], extrude=0.95, z=0.95, mat=hero.MAT['gun']))
    lk = L['lock']
    objs.append(hero.torus(*B(lk['x'], lk['y']), 0.3, 4.85, 0.42, hero.MAT['chrome'], 0.6))
    return objs


def render_ao(drawn, occl):
    """Floor-only renders: sky visibility and the key light's shadow -> occlusion (0 open .. 1 dark)."""
    s = bpy.context.scene
    floor_m = bpy.data.materials.new('Floor')
    floor_m.use_nodes = True
    floor_m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.8, 0.8, 0.8, 1)
    floor_m.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 1.0
    bpy.ops.mesh.primitive_plane_add(size=1, location=(0, 0, 0))
    floor = bpy.context.active_object
    floor.scale = (TW, TH, 1)
    floor.data.materials.append(floor_m)
    for o in drawn + occl:
        o.visible_camera = False
    lights = [o for o in s.objects if o.type == 'LIGHT']
    key = next(o for o in lights if o.name == 'key')
    hero.set_mode('beauty')
    s.render.film_transparent = True
    s.cycles.samples, s.cycles.use_denoising = 256, True
    s.render.resolution_x, s.render.resolution_y = TW * 5, TH * 5
    w = s.world.node_tree.nodes['Background']
    # 1: sky only
    for o in lights:
        o.hide_render = True
    w.inputs['Color'].default_value = (1, 1, 1, 1)
    sky = hero.render(os.path.join(TMP, 'sky.exr'))[..., 0]
    # 2: key light only
    w.inputs['Color'].default_value = (0, 0, 0, 1)
    key.hide_render = False
    sun = hero.render(os.path.join(TMP, 'sun.exr'))[..., 0]
    norm = lambda a: np.clip(a / max(np.percentile(a, 99.5), 1e-4), 0, 1)
    occ = 1 - (0.6 * norm(sky) + 0.4 * norm(sun))
    rgba = np.ones((*occ.shape, 4), np.float32)
    rgba[..., 3] = np.clip(occ * 1.15, 0, 1)
    hero.save_webp(rgba, os.path.join(OUT, 'table-ao.webp'), quality=90)


def main():
    os.makedirs(TMP, exist_ok=True)
    hero.reset()
    hero.mats()
    table_lights()
    prof = profile()
    drawn = [rail(f'rail{i}', line, prof, hero.MAT['gun']) for i, line in enumerate(L['walls'])]
    # a satin crown over the gunmetal: a thinner rail of brushed steel riding on top
    crown = bpy.data.materials['BrushedSteel']
    for o in drawn:
        o.data.materials[0] = crown
    for line in L['walls']:
        for c in corners(line):
            post(c['x'], c['y'])
    drawn = [o for o in bpy.context.scene.objects if o.type in ('MESH', 'CURVE') and not o.hide_render]
    occl = occluders()
    for o in occl:
        o.hide_render = False
        o.visible_camera = False  # only shadows / occlusion
    hero.camera(TH, TW * PPU, TH * PPU)
    w, h = TW * PPU, TH * PPU
    atlases = [np.zeros((h, w, 4), np.float32) for _ in range(3)]
    hero.pack(hero.render_cell('rails', TH, w, h), atlases, 0, 0)
    hero.save_webp(atlases[0], os.path.join(OUT, 'table-rails.webp'), quality=90)
    hero.save_webp(atlases[1], os.path.join(OUT, 'table-rails-maps.webp'), alpha=False, quality=95)
    render_ao(drawn, occl)
    shutil.rmtree(TMP, ignore_errors=True)


if __name__ == '__main__':  # build_glb.py imports the rail / post helpers
    main()
