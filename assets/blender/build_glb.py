"""
Neon Nightfall Pinball: the table hardware as one glTF for the 3D renderer (src/render/ThreePinballRenderer.ts).

Run headless from the repo root (Blender 4.2+ / 5.x), after `node assets/tools/export_layout.mjs` whenever walls /
slings / core / lock move:
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P assets/blender/build_glb.py

Writes public/models/table.glb. The geometry comes from the same builders as the baked sprites (build_hero.py,
build_table.py, build_parts.py), with plain PBR materials (the sprite scripts' MODE mix nodes, procedural prints and
the scorch decals don't survive glTF). Exported WITHOUT the y-up conversion, so the file keeps Blender's frame:
x right, y up the table (= -game y), z out of the playfield, 1 unit = 1 world unit. That is exactly the frame of the
renderer's table group, so nodes need no conversion.

Top-level nodes (one joined mesh each; the renderer finds them by name):
    rails              every wall rail + its chrome posts, in table coordinates
    sling0, sling1     gunmetal base, printed cap (material SlingCap, lit at runtime), rubber ring, chrome posts
    slingband0, 1      the rubber on the kicking face (flexes along the normal on a kick)
    core0 .. core3     the core tower's damage stages, centred on the tower (local frame)
    scoop, turbine     the memory scoop (bore below z = 0) and its 7-blade turbine, centred on the lock
    plunger            the tip block, centred on it (material Slot = the charge slot)
    flipper            pivot at the origin, +x toward the tip (rubber = material FlipperRubber, tinted at runtime)
    bumper             pop bumper cap for r = 5.5 (BumperDome / BumperLed tinted at runtime), base at z = 0
Materials the renderer drives by name: SlingCap, FlipperRubber, BumperDome, BumperLed, CrackEmber, CoreInside, Slot.
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_hero as hero  # noqa: E402
import build_table as table  # noqa: E402
import build_parts as parts  # noqa: E402

REPO = hero.REPO
OUT = os.path.join(REPO, 'public', 'models', 'table.glb')
L = table.L


def pm(name, color, metal=0.0, rough=0.4, emit=None, strength=0.0, coat=0.0):
    """A plain Principled material (what glTF can carry)."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (*color, 1)
    p.inputs['Metallic'].default_value = metal
    p.inputs['Roughness'].default_value = rough
    if 'Coat Weight' in p.inputs:
        p.inputs['Coat Weight'].default_value = coat
    if emit is not None:
        p.inputs['Emission Color'].default_value = (*emit, 1)
        p.inputs['Emission Strength'].default_value = strength
    return m


def materials():
    M = hero.MAT
    M['gun'] = pm('Gunmetal', (0.16, 0.18, 0.23), 1.0, 0.42)
    M['steel'] = pm('BrushedSteel', (0.72, 0.75, 0.82), 1.0, 0.3)
    M['chrome'] = pm('Chrome', (0.92, 0.93, 0.97), 1.0, 0.12)
    M['dark'] = pm('Anodised', (0.03, 0.035, 0.045), 0.6, 0.3)
    M['bay'] = pm('BayDark', (0.015, 0.017, 0.022), 0.0, 0.6)
    M['lens'] = pm('Lens', (0.02, 0.02, 0.025), 0.0, 0.08)
    M['crack'] = pm('CrackGroove', (0.0, 0.0, 0.0), 0.0, 0.9)
    M['ember'] = pm('CrackEmber', (0.06, 0.01, 0.01), 0.0, 0.7, (1.0, 0.18, 0.08), 2.0)
    M['core'] = pm('CoreInside', (0.08, 0.02, 0.02), 0.0, 0.6, (1.0, 0.3, 0.15), 1.5)
    M['hazard'] = pm('Hazard', (0.62, 0.45, 0.04), 0.2, 0.38)
    M['rubber'] = pm('Rubber', (0.025, 0.025, 0.03), 0.0, 0.65)
    M['slot'] = pm('Slot', (0.08, 0.06, 0.1), 0.0, 0.4, (1.0, 1.0, 1.0), 1.0)
    M['scorch'] = pm('Scorch', (0.01, 0.008, 0.006), 0.0, 0.95)
    M['blade'] = pm('Blade', (0.6, 0.63, 0.7), 1.0, 0.45)
    M['bore'] = pm('Bore', (0.09, 0.1, 0.13), 0.3, 0.55)
    M['cap'] = pm('SlingCap', (0.07, 0.09, 0.18), 0.0, 0.25, (1.0, 1.0, 1.0), 0.0, coat=1.0)
    M['pearl'] = pm('Pearl', (0.9, 0.92, 0.97), 0.0, 0.22, coat=1.0)
    M['frubber'] = pm('FlipperRubber', (0.82, 0.82, 0.84), 0.0, 0.5, (1.0, 1.0, 1.0), 0.0)
    M['dome'] = pm('BumperDome', (0.06, 0.07, 0.09), 0.0, 0.06, (1.0, 1.0, 1.0), 0.0, coat=1.0)
    M['led'] = pm('BumperLed', (1.0, 1.0, 1.0), 0.0, 0.3, (1.0, 1.0, 1.0), 1.0)
    M['ink'] = pm('InkPale', (0.85, 0.87, 0.92), 0.0, 0.35)


def snapshot():
    return set(bpy.data.objects)


def finish(name, before, drop_mat=None):
    """Join everything created since `before` into one mesh object called `name` (curves / text converted, modifiers
    applied). Objects using `drop_mat` are deleted first (scorch decals: transparent in Cycles, opaque in glTF)."""
    new = [o for o in bpy.data.objects if o not in before and o.type in ('MESH', 'CURVE', 'FONT')]
    for o in list(new):
        if drop_mat and any(s.material and s.material.name == drop_mat for s in o.material_slots):
            new.remove(o)
            bpy.data.objects.remove(o, do_unlink=True)
    bpy.ops.object.select_all(action='DESELECT')
    for o in new:
        o.hide_render = False
        o.hide_set(False)
        o.select_set(True)
    bpy.context.view_layer.objects.active = new[0]
    bpy.ops.object.convert(target='MESH')
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)  # every origin at the frame origin
    if len(new) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name
    o.data.name = name
    return o


def decimate(o, ratio):
    """Collapse-decimate a joined part (keeps sharp edges: split normals by angle first). The tower stages and the
    scoop were modelled for 24 px/u atlas renders; on screen they are ~10 u wide, so half the triangles is invisible."""
    bpy.context.view_layer.objects.active = o
    m = o.modifiers.new('dec', 'DECIMATE')
    m.decimate_type = 'COLLAPSE'
    m.ratio = ratio
    m.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier='dec')
    return o


def T(x, y):
    """Game table (y down) -> export frame (y up the table)."""
    return (x, -y)


# ------------------------------------------------------------------ parts

# triangle budget (T5): ratio of triangles kept per part
DECIMATE = {'core': 0.4, 'scoop': 0.55, 'bumper': 0.6}

def post(x, y, r=1.5, h=table.RAIL_H + 0.2):
    """Chrome post (lighter than the baked one: it is drawn every frame, and the overhaul layout has ~40 of them,
    so ~500 triangles each; a few px wide on a phone)."""
    hero.cylinder(x, y, h / 2, r, h, hero.MAT['steel'], 16)
    bpy.ops.mesh.primitive_torus_add(major_radius=r * 0.75, minor_radius=0.3, location=(x, y, h), major_segments=20, minor_segments=6)
    t = bpy.context.active_object
    t.scale.z = 0.7
    bpy.ops.object.shade_smooth()
    t.data.materials.append(hero.MAT['chrome'])
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r * 0.63, location=(x, y, h), segments=14, ring_count=7)
    d = bpy.context.active_object
    d.scale.z = 0.6
    bpy.ops.object.shade_smooth()
    d.data.materials.append(hero.MAT['chrome'])


def build_rails():
    prof = table.profile()  # made before the snapshot: it must outlive the conversion and not join the mesh
    before = snapshot()
    for i, line in enumerate(L['walls']):
        # drop near-duplicate points ((0, 45) appears twice): a zero-length segment ends the bevel sweep there
        clean = [line[0]]
        for p in line[1:]:
            if math.hypot(p['x'] - clean[-1]['x'], p['y'] - clean[-1]['y']) > 1e-3:
                clean.append(p)
        table.rail(f'rail{i}', clean, prof, hero.MAT['steel'])
    for line in L['walls']:
        for c in table.corners(line):
            post(*table.B(c['x'], c['y']))
    o = finish('rails', before)
    bpy.data.objects.remove(prof, do_unlink=True)
    # build_table centres the table; the export frame has its origin at the table's top-left corner
    o.location = (L['width'] / 2, -L['height'] / 2, 0)
    bpy.ops.object.select_all(action='DESELECT')
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.transform_apply(location=True, rotation=False, scale=False)


def build_sling(i, sl):
    pts = [T(p['x'], p['y']) for p in sl['points']]
    before = snapshot()
    hero.poly_curve('base', hero.inset(pts, 0.25), extrude=0.45, bevel=0.2, bevel_res=3, z=0.65, mat=hero.MAT['gun'])
    cx, cy = sum(p[0] for p in pts) / 3, sum(p[1] for p in pts) / 3
    cap = [(cx + (x - cx) * 0.8, cy + (y - cy) * 0.8) for x, y in pts]
    hero.poly_curve('cap', hero.inset(cap, 0.3), extrude=0.12, bevel=0.14, bevel_res=3, z=1.42, mat=hero.MAT['cap'])
    # rubber ring around the three posts (the face segment is its own node: it flexes on a kick)
    a, b = T(sl['face'][0]['x'], sl['face'][0]['y']), T(sl['face'][1]['x'], sl['face'][1]['y'])
    rest = [p for p in pts if p != a and p != b]
    ring = [b, rest[0], a] if rest else [b, a]
    hero.tube('ring', ring, 0.42, 0.75, hero.MAT['rubber'], flat=0.9)
    for x, y in pts:
        post(x, y, r=0.9, h=1.9)
    finish(f'sling{i}', before)
    before = snapshot()
    hero.tube('band', [a, b], 0.42, 0.75, hero.MAT['rubber'], flat=0.9)
    finish(f'slingband{i}', before)


def build_flipper():
    before = snapshot()
    M = hero.MAT
    body = parts.poly_curve('fbody', parts.bat_outline(-0.32), True, extrude=0.45, bevel=0.32, bevel_res=4)
    body.data.materials.append(M['pearl'])
    body.location.z = 0.75
    ridge = parts.poly_curve('fridge', [(0.9, 0.0), (parts.FL_LEN - 1.6, 0.0)], False, bevel=0.22, bevel_res=3, fill=False)
    ridge.data.materials.append(M['pearl'])
    ridge.location.z = 1.53
    hero.cylinder(0, 0, 1.6, 0.75, 0.5, M['chrome'], 32)
    hero.box('fslot', 0, 0, 1.2, 0.24, 0.2, 1.82, M['bay'], bevel=0.0)
    # the rubber ring sticks out past the pearl body (the sprite rendered it on its own; here it must show around it)
    rub = parts.poly_curve('frub', parts.bat_outline(0.02) + [parts.bat_outline(0.02)[0]], True, bevel=0.32, bevel_res=3, fill=False)
    rub.data.materials.append(M['frubber'])
    rub.location.z = 0.7
    finish('flipper', before)


def build_bumper():
    before = snapshot()
    M = hero.MAT
    R = parts.BUMPER_R - 0.08
    inner = R * 0.62
    bpy.ops.mesh.primitive_torus_add(major_radius=(R + inner) / 2, minor_radius=(R - inner) / 2, major_segments=64,
                                     minor_segments=12, location=(0, 0, 0.8))
    ring = bpy.context.active_object
    ring.scale.z = 0.45
    ring.data.materials.append(M['steel'])
    bpy.ops.object.shade_smooth()
    step = hero.cylinder(0, 0, 0.75, inner + 0.15, 0.6, M['gun'], 64)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=inner, segments=48, ring_count=20, location=(0, 0, 0.9))
    dome = bpy.context.active_object
    dome.scale.z = 0.38
    dome.data.materials.append(M['dome'])
    bpy.ops.object.shade_smooth()
    bpy.ops.mesh.primitive_torus_add(major_radius=inner * 0.55, minor_radius=0.12, major_segments=48, minor_segments=6,
                                     location=(0, 0, 1.12))
    led = bpy.context.active_object
    led.data.materials.append(M['led'])
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.32, location=((R + inner) / 2 * math.cos(a), (R + inner) / 2 * math.sin(a), 1.12),
                                             segments=12, ring_count=6)
        bpy.context.active_object.data.materials.append(M['chrome'])
        bpy.ops.object.shade_smooth()
    font = '/System/Library/Fonts/Supplemental/Arial Black.ttf'
    cu = bpy.data.curves.new('label', 'FONT')
    cu.body = '56K'
    if os.path.exists(font):
        cu.font = bpy.data.fonts.load(font)
    cu.size, cu.align_x, cu.align_y, cu.extrude = 1.45, 'CENTER', 'CENTER', 0.02
    label = bpy.data.objects.new('label', cu)
    label.location = (0, -0.95, 0.9 + inner * 0.38 - 0.02)
    bpy.context.scene.collection.objects.link(label)
    cu.materials.append(M['ink'])
    _ = step
    decimate(finish('bumper', before), DECIMATE['bumper'])


def build_hero_parts():
    for stage in range(4):
        before = snapshot()
        hero.build_core(stage)
        decimate(finish(f'core{stage}', before, drop_mat='Scorch'), DECIMATE['core'])
    before = snapshot()
    hero.build_scoop()
    decimate(finish('scoop', before), DECIMATE['scoop'])
    before = snapshot()
    hero.build_turbine()
    finish('turbine', before)
    before = snapshot()
    hero.build_plunger()
    finish('plunger', before)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    materials()
    build_rails()
    for i, sl in enumerate(L['slings']):
        build_sling(i, sl)
    build_hero_parts()
    build_flipper()
    build_bumper()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=False, export_apply=True,
                              export_texcoords=False, export_normals=True, export_cameras=False, export_lights=False)
    tris = 0
    for o in bpy.data.objects:
        if o.type == 'MESH':
            o.data.calc_loop_triangles()
            tris += len(o.data.loop_triangles)
    print('wrote', OUT, os.path.getsize(OUT), 'bytes', tris, 'tris')


if __name__ == '__main__':
    main()
