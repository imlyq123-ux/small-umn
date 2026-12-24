"""Rooms seen through windows: textures/bldg_rooms.webp (colour) and bldg_rooms_z.webp (depth), for facades.js.

Path-traces 19 furnished rooms in one-point perspective with Blender's Python module. Furniture is from
Poly Haven (CC0) and is downloaded once to osm_cache/rooms. usage: build_rooms.py [room names]
Needs: bpy (Blender 5.0, Python 3.11), numpy, pillow
"""
import bpy, math, os, sys, random
from mathutils import Vector, Matrix
R=random.Random(4)
def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s=bpy.context.scene;s.render.engine='CYCLES';s.cycles.samples=int(os.environ.get('SPP',96));s.cycles.use_denoising=True
    s.cycles.max_bounces=6;s.render.threads_mode='FIXED';s.render.threads=8
    s.view_settings.view_transform='Standard';s.view_settings.exposure=-0.9
    w=bpy.data.worlds.new('w');s.world=w;w.use_nodes=True;w.node_tree.nodes['Background'].inputs[0].default_value=(0,0,0,1)
MATS={}
def mat(c,rough=.7,metal=0,emit=0):
    k=(tuple(c),rough,metal,emit)
    if k in MATS:return MATS[k]
    m=bpy.data.materials.new('m');m.use_nodes=True;b=m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value=(*c,1);b.inputs['Roughness'].default_value=rough;b.inputs['Metallic'].default_value=metal
    if emit:b.inputs['Emission Color'].default_value=(*c,1);b.inputs['Emission Strength'].default_value=emit
    MATS[k]=m;return m
def wood(c1,c2,sc=6,axis=0):
    m=bpy.data.materials.new('w');m.use_nodes=True;n=m.node_tree;b=n.nodes['Principled BSDF']
    t=n.nodes.new('ShaderNodeTexCoord');mp=n.nodes.new('ShaderNodeMapping');ns=n.nodes.new('ShaderNodeTexNoise');r=n.nodes.new('ShaderNodeValToRGB');br=n.nodes.new('ShaderNodeTexBrick')
    n.links.new(t.outputs['Generated'],mp.inputs[0]);mp.inputs['Scale'].default_value=(3,40,3) if axis else (40,3,3)
    n.links.new(mp.outputs[0],ns.inputs['Vector']);n.links.new(ns.outputs[0],r.inputs[0]);r.color_ramp.elements[0].color=(*c1,1);r.color_ramp.elements[1].color=(*c2,1)
    r.color_ramp.elements[0].position=.3;r.color_ramp.elements[1].position=.7
    n.links.new(r.outputs[0],b.inputs['Base Color']);b.inputs['Roughness'].default_value=.45;return m
def tile(c1,c2,mortar,scale=8,bw=.5,rh=.5,off=0):
    m=bpy.data.materials.new('t');m.use_nodes=True;n=m.node_tree;b=n.nodes['Principled BSDF'];t=n.nodes.new('ShaderNodeTexCoord');br=n.nodes.new('ShaderNodeTexBrick')
    br.offset=off;br.inputs['Color1'].default_value=(*c1,1);br.inputs['Color2'].default_value=(*c2,1);br.inputs['Mortar'].default_value=(*mortar,1);br.inputs['Scale'].default_value=1
    br.inputs['Brick Width'].default_value=bw;br.inputs['Row Height'].default_value=rh;br.inputs['Mortar Size'].default_value=.008
    n.links.new(t.outputs['Object'],br.inputs['Vector']);n.links.new(br.outputs['Color'],b.inputs['Base Color']);b.inputs['Roughness'].default_value=.4;return m
# axes: x right, y into the room (depth), z up. Origin: floor, window centre.
import bmesh
from mathutils import Euler
def _add(bm,loc,rot,m,smooth):
    me=bpy.data.meshes.new('p');bm.to_mesh(me);bm.free()
    if smooth:me.polygons.foreach_set('use_smooth',[True]*len(me.polygons))
    me.materials.append(m if not isinstance(m,tuple) else mat(m));o=bpy.data.objects.new('p',me);o.location=loc;o.rotation_euler=rot;bpy.context.collection.objects.link(o);return o
def box(x,y,z,w,d,h,m,rz=0,bev=.01):
    bm=bmesh.new();bmesh.ops.create_cube(bm,size=1,matrix=Matrix.Diagonal((w,d,h,1)))
    if bev and min(w,d,h)>bev*2.5:bmesh.ops.bevel(bm,geom=bm.edges[:],offset=bev,segments=2,affect='EDGES',profile=.5)
    return _add(bm,(x,y,z+h/2),(0,0,rz),m,False)
def cyl(x,y,z,r,h,m):
    bm=bmesh.new();bmesh.ops.create_cone(bm,cap_ends=True,segments=20,radius1=r,radius2=r,depth=h);return _add(bm,(x,y,z+h/2),(0,0,0),m,False)
def sph(x,y,z,r,m,s=(1,1,1)):
    bm=bmesh.new();bmesh.ops.create_uvsphere(bm,u_segments=18,v_segments=11,radius=r,matrix=Matrix.Diagonal((*s,1)));return _add(bm,(x,y,z),(0,0,0),m,True)
CACHE={}
def ph(n,x,y,z=0,rz=0,h=None,w=None):
    """import a Poly Haven model standing at x,y,z; h: wanted height"""
    f=f'ph/{n}/{n}.gltf'
    if n not in CACHE:
        before=set(bpy.data.objects);bpy.ops.import_scene.gltf(filepath=f);new=[o for o in bpy.data.objects if o not in before and o.type=='MESH']
        for o in new:
            o.data.transform(o.matrix_world);
        for o in bpy.data.objects:
            if o not in before and o.type!='MESH':bpy.data.objects.remove(o)
        for o in new:o.parent=None;o.matrix_world=Matrix.Identity(4)
        pts=[v.co for o in new for v in o.data.vertices];lo=[min(p[i] for p in pts) for i in range(3)];hi=[max(p[i] for p in pts) for i in range(3)]
        for o in new:o.data.transform(Matrix.Translation((-(lo[0]+hi[0])/2,-(lo[1]+hi[1])/2,-lo[2])));o.hide_render=True
        CACHE[n]=(new,[hi[i]-lo[i] for i in range(3)])
    src,size=CACHE[n];s=(h/size[2]) if h else (w/size[0]) if w else 1
    for o in src:
        c=bpy.data.objects.new(n,o.data);bpy.context.collection.objects.link(c);c.matrix_world=Matrix.Translation((x,y,z))@Matrix.Rotation(rz,4,'Z')@Matrix.Scale(s,4)
    return [v*s for v in size]
def shell(W,H,D,wall,floor,ceil=(.75,.74,.7),back=None):
    t=.1;box(0,D/2,-t,W+.4,D,t,floor,bev=0);box(0,D/2,H,W+.4,D,t,ceil,bev=0);box(-W/2-t/2,D/2,0,t,D,H,wall,bev=0);box(W/2+t/2,D/2,0,t,D,H,wall,bev=0);box(0,D+t/2,0,W+.4,t,H,back or wall,bev=0)
def area(x,y,z,sx,sy,e,c=(1,.93,.82),rot=(0,0,0)):
    l=bpy.data.lights.new('l','AREA');l.shape='RECTANGLE';l.size=sx;l.size_y=sy;l.energy=e;l.color=c;o=bpy.data.objects.new('l',l);o.location=(x,y,z);o.rotation_euler=rot;bpy.context.collection.objects.link(o)
def lamp(x,y,z,e,c=(1,.82,.6),r=.06):
    l=bpy.data.lights.new('l','POINT');l.energy=e;l.color=c;l.shadow_soft_size=r;o=bpy.data.objects.new('l',l);o.location=(x,y,z);bpy.context.collection.objects.link(o)
def panels(W,H,D,nx,ny,e=45):
    for i in range(nx):
        for j in range(ny):
            x=(i+.5)/nx*W-W/2;y=(j+.5)/ny*D;box(x,y,H-.012,1.2,.6,.02,mat((1,.96,.88),.5,0,5),bev=0);area(x,y,H-.03,1.1,.5,e,(1,.95,.86))
def pend(x,y,H,z,e=25,c=(.05,.05,.05)):
    cyl(x,y,z+.2,.008,H-z-.2,c)
    bpy.ops.mesh.primitive_cone_add(radius1=.19,radius2=.05,depth=.2,location=(x,y,z+.12));bpy.context.object.data.materials.append(mat(c,.4))
    sph(x,y,z+.05,.055,mat((1,.75,.45),.5,0,40));lamp(x,y,z-.02,e)
def door(x,D,c=(.3,.2,.13)):
    box(x,D-.03,0,1.05,.06,2.15,(.5,.48,.44));box(x,D-.06,0,.92,.05,2.06,c);sph(x+.36,D-.12,1,.035,mat((.6,.5,.3),.3,1))
def picture(x,y,z,w,h,rz=0):
    c=[R.uniform(.05,.7) for _ in range(3)];box(x,y,z,w,.03,h,(.05,.045,.04),rz);n=Vector((math.sin(rz),-math.cos(rz)));box(x+n.x*.02,y+n.y*.02,z+.05,w-.1,.02,h-.1,(.75,.73,.68),rz)
    for _ in range(3):
        a=R.uniform(-.25,.25)*w;box(x+n.x*.032+math.cos(rz)*a,y+n.y*.032+math.sin(rz)*a,z+R.uniform(.12,.4)*h,R.uniform(.15,.4)*w,.01,R.uniform(.15,.4)*h,tuple(min(1,v*R.uniform(.5,1.5)) for v in c),rz,0)
def books(x,y,z,w,rz=0,d=.18):
    u=-w/2;dx,dy=math.cos(rz),math.sin(rz)
    while u<w/2-.05:
        t=R.uniform(.02,.05);h=R.uniform(.18,.27);c=R.choice([(.35,.05,.04),(.05,.12,.3),(.07,.2,.1),(.6,.52,.4),(.5,.3,.05),(.08,.08,.09),(.6,.6,.58),(.3,.1,.25)]);box(x+dx*(u+t/2),y+dy*(u+t/2),z,t*.95,d,h,c,rz,0);u+=t
        if R.random()<.06:u+=.1
def shelf(x,y,w,h,n,rz=0,fill='books',d=.32,c=(.32,.2,.11),back=True):
    m=mat(c,.5);dx,dy=math.cos(rz),math.sin(rz)
    for k in(-1,1):box(x+dx*k*w/2,y+dy*k*w/2,0,.03,d,h,m,rz,0)
    if back:box(x-dy*d/2*1,y+dx*d/2*1,0,w,.02,h,m,rz,0)
    for i in range(n+1):
        z=.08+(h-.12)*i/n;box(x,y,z,w,d,.025,m,rz,0)
        if i==n or not fill:continue
        if fill=='books':books(x,y,z+.025,w-.1,rz)
        elif fill=='goods':
            u=-w/2+.08;gap=(h-.12)/n-.06
            while u<w/2-.12:
                c2=R.choice([(.7,.06,.04),(.75,.5,.03),(.04,.2,.55),(.05,.4,.12),(.75,.73,.7),(.5,.18,.03),(.35,.05,.35),(.03,.35,.45)]);bw=R.uniform(.08,.2);bh=min(gap,R.uniform(.12,.34))
                for r in range(max(1,int(R.uniform(1,3.2)))):
                    if u+bw>w/2-.04:break
                    (cyl(x+dx*(u+bw/2),y+dy*(u+bw/2),z+.025,bw*.4,bh,c2) if bw<.11 else box(x+dx*(u+bw/2),y+dy*(u+bw/2),z+.025,bw*.94,d*.75,bh,c2,rz,0));u+=bw
                u+=.02
def person(x,y,rz=0,sit=0,top=None,bot=None):
    top=top or R.choice([(.35,.03,.05),(.08,.12,.25),(.5,.48,.45),(.05,.05,.06),(.3,.33,.2),(.6,.35,.05)]);bot=bot or R.choice([(.04,.05,.1),(.05,.05,.05),(.25,.2,.13)]);skin=R.choice([(.55,.33,.22),(.3,.16,.09),(.62,.42,.32),(.13,.07,.04)]);hair=R.choice([(.02,.015,.01),(.12,.06,.03),(.3,.19,.08)])
    c,s=math.cos(rz),math.sin(rz);P=lambda a,b:(x+c*a-s*b,y+s*a+c*b);z=0 if not sit else -.42
    if not sit:
        for k in(-1,1):sph(*P(k*.09,0),.45,.1,bot,(.85,.95,4.6))
    else:
        for k in(-1,1):sph(*P(k*.09,-.2),.5,.1,bot,(.85,2.6,.9));sph(*P(k*.09,-.42),.25,.075,bot,(.8,.9,3.4))
    sph(*P(0,0),1.16+z,.2,top,(1,.62,1.65))
    for k in(-1,1):o=sph(*P(k*.24,-.05),1.13+z,.065,top,(.85,1,4));o.rotation_euler=(-.15,k*-.12,rz)
    sph(*P(0,-.01),1.5+z,.06,skin,(1,1,1.2));sph(*P(0,-.02),1.66+z,.105,skin,(.85,1,1.2));sph(*P(0,.015),1.69+z,.112,hair,(.92,1,1.15))
def bed(x,y,w=1.4,l=2,rz=0,c=(.12,.18,.3),head=(.25,.15,.09)):
    ca,sa=math.cos(rz),math.sin(rz);P=lambda a,b:(x+ca*a-sa*b,y+sa*a+ca*b)
    box(*P(0,0),.1,w,l,.22,head,rz);box(*P(0,0),.32,w-.04,l-.04,.24,(.75,.73,.7),rz,.06);box(*P(0,-.25),.4,w+.06,l*.74,.19,c,rz,.08);box(*P(0,l/2),0,w+.06,.06,1.05,head,rz)
    for k in(-1,1) if w>1.2 else (0,):sph(*P(k*w*.24,l/2-.32),.63,.3,(.8,.79,.76),(1,.65,.32)).rotation_euler=(0,0,rz)
def rug(x,y,w,d,c):box(x,y,0,w,d,.015,c,0,0)
def tv(x,y,z,w,rz=0):box(x,y,z,w,.05,w*.57,(.01,.01,.012),rz);
def monitor(x,y,z,rz=0,on=True):
    c,s=math.cos(rz),math.sin(rz);box(x,y,z,.2,.16,.02,(.05,.05,.05),rz);box(x,y,z,.04,.04,.2,(.05,.05,.05),rz);box(x,y,z+.14,.56,.03,.34,(.02,.02,.02),rz);box(x+s*.02,y-c*.02,z+.16,.52,.01,.3,mat(R.choice([(.35,.5,.75),(.7,.72,.75),(.15,.2,.3)]),.3,0,1.6),rz,0)
def deskset(x,y,rz):
    c,s=math.cos(rz),math.sin(rz);P=lambda a,b:(x+c*a-s*b,y+s*a+c*b)
    box(*P(0,0),.71,1.5,.75,.035,(.55,.42,.28),rz)
    for k in(-1,1):box(*P(k*.7,0),0,.05,.65,.71,(.5,.5,.5),rz)
    monitor(*P(0,.18),.745,rz);box(*P(0,-.12),.745,.42,.14,.02,(.05,.05,.05),rz);box(*P(.5,.05),.745,.22,.3,.05,(.75,.74,.7),rz)
    chair(*P(0,-.75),rz)
def chair(x,y,rz,c=(.04,.04,.05)):
    ca,sa=math.cos(rz),math.sin(rz);P=lambda a,b:(x+ca*a-sa*b,y+sa*a+ca*b)
    cyl(*P(0,0),.06,.03,.4,(.1,.1,.1))
    for i in range(5):box(*P(.13*math.cos(i*1.256),.13*math.sin(i*1.256)),.04,.27,.04,.03,(.08,.08,.08),rz+i*1.256)
    box(*P(0,0),.44,.48,.46,.07,c,rz,.03);box(*P(0,-.22),.58,.44,.05,.52,c,rz,.03)
def stool(x,y,h=.72):cyl(x,y,h-.04,.17,.05,(.3,.17,.08));[box(x+a*.12,y+b*.12,0,.025,.025,h,(.05,.05,.05),0,0) for a in(-1,1) for b in(-1,1)]
def table2(x,y,w=.7,l=.7,c=(.32,.19,.1)):
    box(x,y,.72,w,l,.035,c);cyl(x,y,.02,.035,.7,(.05,.05,.05));cyl(x,y,0,.24,.025,(.05,.05,.05));cyl(x+.1,y+.1,.755,.03,.1,(.8,.8,.78));cyl(x-.15,y-.08,.755,.1,.015,(.8,.8,.78))
def menu(x,D,z,w,h,rows=8,bg=(.02,.02,.022)):
    box(x,D,z,w,.05,h,bg,0,0)
    for i in range(rows):
        y=z+h-.12-i*(h-.2)/rows;l=R.uniform(.3,.5)*w;box(x-w/2+.08+l/2,D-.03,y,l,.01,.025,mat((.9,.88,.8),.5,0,1),0,0);box(x+w/2-.16,D-.03,y,.12,.01,.025,mat((.9,.7,.3),.5,0,1),0,0)
    
# ---- rooms: name -> (W,H,D, builder)
def cafe(W,H,D):
    shell(W,H,D,(.5,.46,.38),wood((.17,.09,.045),(.3,.17,.09),axis=1),(.09,.085,.08),tile((.32,.09,.06),(.24,.07,.05),(.4,.37,.33),bw=.22,rh=.075,off=.5))
    box(.6,D-2.1,0,4.2,.6,1.05,wood((.12,.06,.03),(.25,.14,.07)));box(.6,D-2.1,1.05,4.4,.75,.05,(.6,.58,.55));box(1.9,D-2.1,1.1,1.2,.5,.42,mat((.7,.75,.75),.05))
    for i in range(5):sph(1.5+i*.2,D-2.15,1.2,.06,(.45,.24,.08))
    box(-.4,D-1.95,1.1,.75,.5,.45,mat((.6,.6,.6),.25,1));shelf(-.6,D-.2,2,1,2,0,'goods',c=(.2,.12,.06));menu(1.6,D-.05,1.75,2.6,1.05,9);menu(-1,D-.05,1.9,1.7,.85,6)
    person(-.6,D-1.45,0,top=(.03,.03,.03));person(.9,D-1.4,.2,top=(.03,.03,.03));person(.4,D-3.1,3.1)
    for x,y in((-2.6,1.2),(-2.5,3.2),(-.7,1.6),(1.3,1.1),(2.7,2.6),(1.2,3.3),(-2.6,5)):
        table2(x,y);ph('dining_chair_02',x-.65,y,0,math.pi/2,.85);ph('dining_chair_02',x+.65,y,0,-math.pi/2,.85)
    person(-2.6+.62,1.2,-1.57,1);person(1.3-.62,1.1,1.57,1);person(1.3+.62,1.1,-1.57,1);person(2.7-.62,2.6,1.57,1)
    for x in(-2.2,0,2.2):
        for y in(1.3,3.6):pend(x,y,H,2.25,38)
    for y in(1.6,3.4):picture(-W/2+.03,y,1.4,1,.8,math.pi/2)
    ph('potted_plant_01',3,.9,0,0,1.2);area(0,D-1,H-.05,4,.4,90)
def bar(W,H,D):
    shell(W,H,D,wood((.1,.045,.025),(.17,.08,.04)),wood((.1,.05,.03),(.18,.1,.05),axis=1),(.03,.03,.03),(.09,.045,.03))
    box(1.6,D/2+.6,0,.7,D-2.6,1.08,wood((.12,.05,.025),(.24,.11,.05)));box(1.55,D/2+.6,1.08,.85,D-2.4,.05,(.16,.07,.03))
    for i in range(7):stool(.85,1.9+i*.9)
    for z in(1.35,1.75,2.15):
        box(W/2-.17,D/2+.4,z,.28,D-3,.03,(.2,.1,.05))
        for i in range(34):cyl(W/2-.17,1.9+i*(D-3)/34,z+.03,.035,R.uniform(.2,.3),mat(R.choice([(.25,.1,.01),(.03,.15,.04),(.5,.3,.05),(.6,.6,.55),(.3,.02,.02)]),.15))
    area(W/2-.35,D/2+.4,2.6,.1,D-3,60,(1,.7,.4),(0,-.5,0))
    person(2.45,3.4,1.57,top=(.03,.03,.03));person(.85,2.8,-1.57,1);person(.85,3.7,-1.57,1);person(.85,6.4,-1.57,1)
    for y in(1.5,3.5,5.5,7.4):
        box(-W/2+.3,y-.85,0,1.2,.12,1.25,(.13,.05,.03));box(-W/2+.8,y,.72,1.1,.7,.04,(.2,.09,.04));box(-W/2+.8,y-.62,.4,1.1,.4,.1,(.25,.03,.03));box(-W/2+.8,y+.62,.4,1.1,.4,.1,(.25,.03,.03));pend(-W/2+.8,y,H,1.9,16,(.02,.1,.05))
    person(-W/2+.8,3.5+.55,0,1);person(-W/2+.8,3.5-.55,3.14,1)
    for x,c in((-1.7,(1,.05,.05)),(0,(.1,.4,1)),(1.4,(1,.5,.05))):box(x,D-.05,1.9,1,.04,.45,mat(c,.4,0,6),0,0)
    for z in(1.7,):tv(-.2,D-.1,2.5,1.1)
    for y in(2,4.5,7):pend(1.5,y,H,2.1,18)
def fastfood(W,H,D):
    shell(W,H,D,(.72,.7,.65),tile((.36,.34,.31),(.32,.3,.28),(.2,.19,.18),bw=.6,rh=.6),(.78,.77,.74),tile((.8,.79,.76),(.75,.74,.7),(.5,.5,.48),bw=.2,rh=.1,off=.5))
    box(0,D-2.4,0,W-1,.6,1,(.5,.06,.05));box(0,D-2.4,1,W-.9,.75,.05,mat((.6,.6,.6),.3,1))
    for x in(-2,0,2):menu(x,D-1.6,2.05,1.8,.85,7,(.03,.03,.03));box(x*.7,D-2.45,1.05,.35,.3,.35,(.05,.05,.05))
    for x in(-2,.2,1.8):person(x,D-1.9,0,top=(.45,.04,.04))
    box(-1.5,D-.35,0,2,.6,1.9,mat((.6,.6,.6),.3,1));box(1.5,D-.35,.9,2.2,.6,.05,mat((.6,.6,.6),.3,1))
    for x in(-2.6,-.9,.9,2.6):
        for y in(1.1,2.9):
            table2(x,y,.65,.65,(.6,.45,.28))
            for k in(-1,1):box(x+k*.62,y,.42,.42,.42,.04,(.45,.05,.05));box(x+k*.82,y,.42,.04,.42,.42,(.45,.05,.05));cyl(x+k*.62,y,0,.03,.42,(.3,.3,.3))
    person(-2.6-.6,1.1,1.57,1);person(.9+.6,2.9,-1.57,1);person(.9-.6,2.9,1.57,1);person(-.2,D-3.3,3.1);person(.9,D-3.6,3.3)
    panels(W,H,D,3,4,42)
def clothes(W,H,D):
    shell(W,H,D,(.76,.74,.7),wood((.4,.27,.16),(.52,.37,.23),axis=1),(.6,.59,.56))
    def rack(x,y,l,rz):
        c,s=math.cos(rz),math.sin(rz);box(x,y,1.5,l,.03,.03,(.05,.05,.05),rz)
        for k in(-1,1):box(x+c*k*l/2,y+s*k*l/2,0,.03,.4,.03,(.05,.05,.05),rz);box(x+c*k*l/2,y+s*k*l/2,0,.03,.03,1.5,(.05,.05,.05),rz)
        u=-l/2+.08
        while u<l/2-.06:
            col=R.choice([(.35,.02,.05),(.35,.02,.05),(.85,.55,.05),(.6,.58,.55),(.05,.05,.06),(.08,.12,.25),(.3,.32,.3)]);box(x+c*u,y+s*u,.78+R.uniform(0,.12),.05,.42,.66,col,rz,.02);u+=.075
    rack(-1.8,2.6,1.7,0);rack(1.9,2.4,1.7,0);rack(-1.8,5,1.7,0);rack(1.9,5,1.7,0)
    for k in(-1,1):
        for y in(1.8,4.2,6.6):
            box(k*(W/2-.1),y,.2,.06,2.1,2.3,(.5,.36,.22))
            for z in(.6,1.5):
                box(k*(W/2-.3),y,z+.75,.03,2,.03,(.05,.05,.05))
                for i in range(20):box(k*(W/2-.3),y-.95+i*.1,z+.08,.42,.06,.62,R.choice([(.35,.02,.05),(.85,.55,.05),(.6,.58,.55),(.05,.05,.06),(.35,.02,.05)]),0,.015)
    box(0,3.7,0,1.3,2,.75,(.5,.36,.22))
    for i in range(4):
        for j in range(3):
            for q in range(R.randint(2,5)):box(-.42+i*.28*1.0,3+j*.55,.75+q*.045,.25,.34,.04,R.choice([(.35,.02,.05),(.8,.55,.08),(.6,.58,.55),(.1,.1,.12)]),0,.01)
    box(0,D-1.2,0,2.4,.6,1.05,(.35,.02,.05));monitor(-.5,D-1.2,1.05);person(.3,D-.7);person(-.9,4.6,2.5);person(.95,2.6,.8)
    for i in range(5):picture(-2.6+i*1.3,D-.04,1.7,1,1)
    for x in(-1.1,.9):# mannequins
        person(x,.75,3.14*0,top=(.35,.02,.05) if x<0 else (.8,.5,.05),bot=(.05,.05,.07))
    panels(W,H,D,3,4,34)
def grocery(W,H,D):
    shell(W,H,D,(.7,.69,.64),tile((.55,.54,.5),(.5,.49,.46),(.35,.34,.32),bw=.35,rh=.35),(.78,.77,.74))
    for x in(-1.5,.4):
        for k in(-1,1):
            for y in(2.7,4.2,5.7):shelf(x+k*.2,y,1.45,1.75,5,math.pi/2*-k,'goods',.34,(.65,.64,.6))
        for y in(1.75,):shelf(x,y,.85,1.6,4,0,'goods',.3,(.65,.64,.6))
    for i in range(5):
        x=-2.7+i*1.1;box(x,D-.35,0,1.06,.7,2.2,(.08,.08,.09));box(x,D-.72,.25,.92,.02,1.8,mat((.7,.8,.85),.1,0,.5),0,0)
        for z in range(5):
            for q in range(9):cyl(x-.4+q*.1,D-.76,.3+z*.35,.038,.22,R.choice([(.7,.05,.04),(.05,.3,.1),(.05,.15,.5),(.8,.5,.05),(.6,.6,.6)]))
    box(2.6,1.9,0,.7,2.2,1.02,(.3,.3,.32));box(2.6,1.9,1.02,.8,2.3,.04,(.6,.59,.56));box(2.6,1.5,1.06,.35,.35,.35,(.05,.05,.05));person(3.1,1.9,1.57);person(1.7,2.6,-1.57)
    for z in(1.4,1.8,2.2):shelf(3.35,2.2,2,2.4,6,math.pi/2*-1,'goods',.25,(.5,.5,.48));break
    ph('plastic_crate_01',-2.9,1,0,.2,w=.55);ph('wicker_basket_01',-2.2,.9,0,0,w=.5);panels(W,H,D,3,4,44)
def bookshop(W,H,D):
    shell(W,H,D,(.5,.44,.33),wood((.2,.11,.06),(.33,.2,.11),axis=1),(.68,.66,.6))
    for y in(1.6,2.9,4.2,5.5,6.8):shelf(-W/2+.17,y,1.25,2.5,7,math.pi/2,'books');shelf(W/2-.17,y,1.25,2.5,7,-math.pi/2,'books')
    for x in(-2.4,-1.2,0,1.2,2.4):shelf(x,D-.2,1.15,2.5,7,0,'books')
    for y in(3.4,5.4):shelf(-1.2,y,1.4,1.5,4,0,'books');shelf(1.2,y,1.4,1.5,4,0,'books')
    box(0,1.5,.0,1.8,.9,.75,(.33,.2,.11))
    for i in range(8):
        for q in range(R.randint(1,5)):box(-.75+i%4*.5,1.3+i//4*.4,.75+q*.035,.2,.28,.032,R.choice([(.35,.05,.04),(.05,.12,.3),(.6,.52,.4),(.5,.3,.05),(.6,.6,.58)]),R.uniform(-.2,.2),0)
    person(-.4,4.4,3.0);ph('ArmChair_01',2.1,1.2,0,-.6);ph('potted_plant_02',-2.6,.8,0,0,.9)
    for x in(-1.6,1.6):
        for y in(1.8,4.4,7):pend(x,y,H,2.6,42)
def salon(W,H,D):
    shell(W,H,D,(.74,.72,.68),tile((.12,.12,.12),(.6,.59,.56),(.3,.3,.3),bw=.4,rh=.4),(.76,.75,.72))
    for y in(1.8,3.6,5.4):
        for k in(-1,1):
            ph('BarberShopChair_01',k*1.9,y,0,-k*1.2);box(k*(W/2-.04),y,.95,.04,.9,1.25,mat((.75,.8,.82),.03,1));box(k*(W/2-.2),y,.8,.4,1.2,.05,(.3,.18,.1));[cyl(k*(W/2-.2),y-.4+i*.13,.85,.03,.18,R.choice([(.6,.1,.3),(.1,.3,.5),(.7,.7,.7)])) for i in range(6)];area(k*(W/2-.15),y,2.4,.1,.8,18)
    person(-1.3,3.6,1.57);person(1.9,1.9,1.57,1);box(0,D-1.3,0,1.8,.55,1.05,(.6,.58,.55));person(.2,D-.8);shelf(0,D-.2,2.4,2.2,5,0,'goods',c=(.7,.69,.66));panels(W,H,D,2,3,55);ph('potted_plant_04',-2.9,.8,0,0,1.1)
def lobby(W,H,D):
    shell(W,H,D,(.6,.57,.5),tile((.42,.4,.36),(.38,.36,.33),(.25,.24,.22),bw=.9,rh=.9),(.75,.74,.7),wood((.25,.14,.07),(.38,.23,.13)))
    box(.8,D-1.5,0,3,.7,1.1,wood((.2,.11,.06),(.34,.2,.11)));box(.8,D-1.5,1.1,3.2,.85,.05,(.7,.69,.66));monitor(1.3,D-1.5,1.15);person(.7,D-.9);door(-2.3,D,(.4,.41,.42));door(-1.2,D,(.4,.41,.42))
    rug(-.8,2.6,3.6,2.4,(.13,.15,.2));ph('sofa_02',-1,3.7,0,0,w=2.3);ph('mid_century_lounge_chair',-2.7,2.3,0,1.4,.85);ph('mid_century_lounge_chair',.7,2.2,0,-1.3,.85);ph('modern_coffee_table_01',-1,2.4,0,0,w=1.1);ph('potted_plant_01',2.9,1.2,0,0,1.7);ph('potted_plant_04',-3,D-1,0,0,1.3)
    for x in(-.6,.8,2.2):pend(x,D-1.6,H,2.2,22);picture(W/2-.03,2.5,1.2,1.5,1.1,-math.pi/2)
    panels(W,H,D-1.5,2,3,46)
def living(W,H,D,v=0):
    pal=[((.62,.58,.5),(.13,.2,.3)),((.45,.5,.5),(.5,.2,.08)),((.66,.62,.55),(.2,.25,.15))][v]
    shell(W,H,D,pal[0],wood((.25,.14,.075),(.4,.25,.14),axis=1),(.78,.77,.74))
    rug(-.2,2.3,2.4,1.8,pal[1]);k=1 if v else -1
    ph(['sofa_02','sofa_03','Sofa_01'][v],k*(W/2-.55),2.3,0,-k*math.pi/2,w=2);ph('modern_coffee_table_0%d'%(1+v%2),k*.25,2.3,0,math.pi/2,w=1)
    box(-k*(W/2-.25),2.3,0,.4,1.6,.45,(.3,.18,.1));tv(-k*(W/2-.22),2.3,.55,1.2,k*math.pi/2);ph('dining_table',k*.7,D-1.1,0,0,.75);ph('dining_chair_02',k*.7-.75,D-1.7,0,.2,.85);ph('dining_chair_02',k*.7+.5,D-1.8,0,3,.85)
    door(-k*1.2,D);shelf(-k*(W/2-.2),4,.9,1.9,5,-(-k)*math.pi/2*1,'books');picture(k*(W/2-.03),2.3,1.35,1.1,.75,-k*math.pi/2);picture(k*.7,D-.03,1.3,.9,.7);ph('potted_plant_0%d'%[1,2,4][v],k*(W/2-.5),.65,0,0,1.2)
    lamp(k*(W/2-.5),3.65,1.5,40,r=.12);sph(k*(W/2-.5),3.65,1.55,.13,mat((1,.8,.55),.5,0,5));cyl(k*(W/2-.5),3.65,0,.015,1.4,(.05,.05,.05));lamp(k*.7,D-1.2,H-.6,55,r=.15);sph(k*.7,D-1.2,H-.45,.16,mat((1,.85,.65),.5,0,4));lamp(0,1.8,H-.25,40,r=.2)
    if v==1:person(k*(W/2-.6),2.4,-k*1.57,1)
def bedroom(W,H,D,v=0):
    shell(W,H,D,[(.6,.57,.5),(.4,.46,.5)][v],[mat((.35,.32,.27),.95),wood((.3,.18,.1),(.44,.29,.17),axis=1)][v],(.78,.77,.74))
    if v==0:
        bed(-W/2+.85,D-2.2,1.5,2.05,0,(.1,.16,.3));ph('ClassicNightstand_01',.25,D-1.4,0,0,.6);lamp(.25,D-1.4,.95,30);sph(.25,D-1.4,.85,.11,mat((1,.8,.5),.5,0,6));deskset(W/2-.45,2.2,-math.pi/2)
        shelf(W/2-.2,3.9,1.1,1.8,5,-math.pi/2,'books');[picture(-1.6+i*.9,D-.03,1.4,.6,.8) for i in range(2)];picture(-W/2+.03,2.6,1.3,.9,.6,math.pi/2);door(1.5,D)
        for i in range(6):box(-1.4+R.uniform(-.8,.8),1.5+R.uniform(-.7,.7),0,.3,.35,.05,tuple(R.uniform(.05,.4) for _ in range(3)),R.uniform(0,3),.02)
    else: # dormitory: two loft beds, desks beneath
        for k in(-1,1):
            x=k*(W/2-.52)
            for a in(-1,1):
                for b in(0,2.05):box(x+a*.48,1.6+b,0,.06,.06,1.95,(.42,.28,.15))
            box(x,2.62,1.35,1,2.1,.14,(.42,.28,.15));box(x,2.62,1.49,.95,2.05,.16,(.75,.74,.7),0,.05);box(x,2.4,1.56,1,1.5,.14,(.35,.03,.06) if k<0 else (.1,.25,.3),0,.06);sph(x,3.4,1.72,.28,(.8,.79,.76),(1,.6,.35))
            deskset(x-k*.05,2.5,-k*math.pi/2);box(x,4.5,0,.95,1,2,(.42,.28,.15));lamp(x-k*.1,2.6,1.25,10)
        door(0,D);picture(-W/2+.03,1,1.6,.8,1,math.pi/2);picture(W/2-.03,1,1.7,.7,.9,-math.pi/2);rug(0,2.6,1.2,2,(.35,.03,.06))
        person(.2,3.4,2.4)
    lamp(0,2.3,H-.2,75,r=.2);cyl(0,2.3,H-.1,.2,.1,mat((1,.9,.75),.5,0,4))
def office(W,H,D,v=0):
    shell(W,H,D,[(.68,.66,.6),(.62,.62,.6)][v],[mat((.16,.17,.19),.95),mat((.25,.22,.18),.95)][v],(.78,.77,.74))
    if v==0:
        for x in(-1.5,1.4):
            for y in(1.4,3.4,5.2):
                deskset(x,y,math.pi if x>0 else 0);box(x,y+.45*(1 if x<0 else -1),0,1.7,.05,1.25,(.32,.34,.38))
        person(-1.5,.7,0,1);person(1.4,4.1,3.14,1);person(0,4.4,2.8)
    else:
        deskset(-.7,2,math.pi);shelf(-1.1,D-.2,1.2,2.2,6,0,'books',c=(.35,.22,.12));shelf(.2,D-.2,1.2,2.2,6,0,'books',c=(.35,.22,.12));ph('WoodenChair_01',W/2-.7,1.6,0,-1.2,.9);ph('drawer_cabinet',W/2-.35,3.4,0,-math.pi/2,1.1);picture(-W/2+.03,2.4,1.3,1.1,.8,math.pi/2);person(-.7,2.75,3.14,1)
    door(W/2-.8,D,(.45,.3,.17));ph('potted_plant_04',W/2-.4,.6,0,0,1);panels(W,H,D,2,3,34)
def classroom(W,H,D):
    shell(W,H,D,(.68,.66,.58),tile((.45,.43,.38),(.42,.4,.36),(.36,.34,.3),bw=.3,rh=.3),(.78,.77,.74))
    for x in(-2.2,-.8,.7,2.1):
        for y in(1,2.3,3.6,4.9):
            ph('SchoolDesk_01',x,y,0,math.pi/2,.75);ph('SchoolChair_01',x-.6,y,0,math.pi/2,.8)
            if R.random()<.45:person(x-.6,y,1.57,1)
    box(W/2-.04,3,1,.05,3.6,1.25,(.02,.06,.04));picture(-W/2+.04,3,1.3,2,1,math.pi/2);box(0,D-.04,.95,3.4,.04,1.2,(.72,.72,.7));door(-W/2+.8,D,(.42,.28,.15));person(2.7,D-1.2,1.2);panels(W,H,D,3,3,40)
def lab(W,H,D):
    shell(W,H,D,(.72,.72,.7),mat((.42,.42,.4),.4),(.78,.77,.75))
    for x in(-1.3,1.4):
        box(x,D/2+.2,0,1.3,D-2.2,.88,(.66,.65,.61));box(x,D/2+.2,.88,1.4,D-2.1,.04,(.03,.03,.035))
        for z in(1.35,1.75):
            box(x,D/2+.2,z,.4,D-2.4,.025,(.7,.7,.68))
            for i in range(26):cyl(x+R.uniform(-.12,.12),1.6+i*(D-2.7)/26,z+.025,R.uniform(.03,.06),R.uniform(.1,.25),mat(R.choice([(.6,.65,.65),(.25,.1,.02),(.7,.7,.7),(.1,.25,.5),(.7,.35,.05)]),.15))
        for y in(1.8,3.6,5):monitor(x+.35,y,.92,-math.pi/2);ph('industrial_microscope',x-.35,y+.6,.92,1,.4)
    person(.1,2.6,1.57,top=(.75,.75,.73));person(-2.4,4,-1.57,top=(.75,.75,.73));box(0,D-.4,0,1.8,.75,2.4,(.7,.7,.68));box(0,D-.8,.95,1.5,.02,.8,mat((.3,.4,.42),.1));panels(W,H,D,2,3,52)
def ward(W,H,D):
    shell(W,H,D,(.6,.63,.58),wood((.38,.27,.17),(.48,.35,.23),axis=1),(.78,.77,.75));bed(-.9,2.9,1,2.1,math.pi/2,(.5,.6,.62),(.6,.6,.58));box(-W/2+.05,2.9,.9,.08,2.4,.9,(.42,.28,.16));monitor(-W/2+.3,2,1.4,math.pi/2);cyl(-1.6,1.8,0,.015,1.9,(.6,.6,.6));ph('modern_arm_chair_01',1.2,1.3,0,-1,.85);box(W/2-.3,3.6,0,.55,2,2.2,(.5,.36,.22));tv(W/2-.06,2,1.5,1,-math.pi/2);door(1.2,D,(.45,.3,.18));person(.2,3.6,-1.2,top=(.1,.3,.4),bot=(.1,.3,.4));panels(W,H,D,1,2,60)
def corridor(W,H,D):
    shell(W,H,D,(.7,.67,.58),tile((.4,.38,.34),(.36,.34,.31),(.3,.29,.27),bw=.6,rh=.6),(.78,.77,.75))
    for x in(-2,0,2):door(x,D,(.42,.27,.15))
    for x in(-1,1):box(x,D-.05,1,1.1,.04,.9,(.5,.4,.27));[box(x-.4+i*.2,D-.08,1.15+R.uniform(0,.4),.16,.01,.22,tuple(R.uniform(.2,.8) for _ in range(3)),0,0) for i in range(5)]
    for x in(-2,1.9):box(x,1,.42,1.3,.45,.06,(.42,.27,.15));box(x,1,0,1.1,.3,.42,(.1,.1,.1))
    person(.6,1.7,1.4);person(-1,2,-1.4);person(1.9,1.1,0,1);panels(W,H,D,3,1,60)
def ramp(W,H,D):
    c=(.42,.41,.38);shell(W,H,D,c,mat((.3,.29,.27),.9),(.4,.39,.37))
    for y in(5.5,11):
        for x in(-W/2+.3,W/2-.3):box(x,y,0,.55,.55,H,(.45,.44,.41))
        box(0,y,H-.55,W,.4,.55,(.42,.41,.38))
    for x,y,cc in((-2.7,2.9,(.5,.5,.52)),(0,2.8,(.03,.035,.05)),(2.7,3,(.3,.02,.02)),(-2.7,12.6,(.6,.6,.6)),(.1,12.6,(.04,.08,.2)),(2.7,12.6,(.05,.05,.05))):
        m=mat(cc,.25,.3);g=mat((.02,.025,.03),.08)
        box(x,y,.28,1.8,4.4,.5,m,0,.16);o=box(x,y+.1,.74,1.55,2.4,.56,g,0,.22);box(x,y+.1,1.24,1.35,1.5,.07,m,0,.03)
        for a in(-1,1):
            for b in(-1.35,1.35):
                w=cyl(x+a*.8,y+b,.22,.31,.2,(.02,.02,.02));w.rotation_euler=(0,math.pi/2,0);w.location.z=.31
            box(x+a*.66,y-2.2,.55,.35,.05,.16,mat((.5,.02,.02),.3,0,.4))
        box(x,y-2.21,.5,.5,.02,.12,(.7,.7,.7))
    for x in(-1.35,1.35):
        for y in(2.7,12.6):box(x,y,0,.1,4.8,.006,(.7,.68,.6),0,0)
    for x in(-2,2):
        for y in(3.5,8.3,13):box(x,y,H-.08,1.2,.14,.06,mat((1,.97,.9),.5,0,8),0,0);area(x,y,H-.1,1.1,.12,55,(1,.95,.85))
ROOMS={'cafe':(7,3.6,8,cafe),'bar':(7,3.6,9,bar),'fastfood':(7,3.6,8,fastfood),'clothes':(7,3.6,8,clothes),'grocery':(7,3.6,8,grocery),'bookshop':(7,3.6,8,bookshop),'salon':(7,3.6,8,salon),'lobby':(7,3.6,7,lobby),
 'living0':(4,2.8,5.2,lambda *a:living(*a,0)),'living1':(4,2.8,5.2,lambda *a:living(*a,1)),'bed0':(4,2.8,5,lambda *a:bedroom(*a,0)),'bed1':(4,2.8,5.4,lambda *a:bedroom(*a,1)),
 'office0':(5,3,6,lambda *a:office(*a,0)),'office1':(4.4,3,5,lambda *a:office(*a,1)),'class':(6.4,3.2,7,classroom),'lab':(5.4,3.2,7,lab),'ward':(4.6,3,5.4,ward),'hall':(6,3.2,3.4,corridor),'ramp':(8,3.0,16,ramp)}
ORDER=list(ROOMS)
EYE=1.0 # camera distance in units of room width

N="""sofa_02 sofa_03 Sofa_01 modern_arm_chair_01 ArmChair_01 mid_century_lounge_chair modern_coffee_table_01 modern_coffee_table_02 dining_table dining_chair_02 WoodenChair_01 WoodenTable_01 metal_office_desk SchoolChair_01 SchoolDesk_01 bar_chair_round_01 coffee_table_round_01 round_wooden_table_01 steel_frame_shelves_01 steel_frame_shelves_03 wooden_bookshelf_worn wooden_display_shelves_01 book_encyclopedia_set_01 potted_plant_01 potted_plant_02 potted_plant_04 hanging_industrial_lamp modern_ceiling_lamp_01 hanging_picture_frame_01 hanging_picture_frame_02 hanging_picture_frame_03 fancy_picture_frame_01 CashRegister_01 CoffeeCart_01 BarberShopChair_01 drawer_cabinet modern_wooden_cabinet desk_lamp_arm_01 classic_laptop cardboard_box_01 wine_bottles_01 plastic_crate_01 standing_chalkboard_01 metal_stool_01 ClassicNightstand_01 covered_car russian_food_cans_01 cleaner_tin_01 throw_pillows_01 television_02 side_table_01 painted_wooden_chair_01 Shelf_01 industrial_microscope chemistry_set mounted_fluorescent_lights wicker_basket_01""".split()
def fetch():
    import json, urllib.request
    def get(u):return urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'map-build-script/1.0'}),timeout=60).read()
    for n in N:
        d=f'ph/{n}/'
        if os.path.exists(d+n+'.gltf'):continue
        g=json.loads(get('https://api.polyhaven.com/files/'+n))['gltf']['1k']['gltf']
        for k,u in [(k,v['url']) for k,v in g['include'].items()]+[(n+'.gltf',g['url'])]:
            assert '..' not in k;os.makedirs(os.path.dirname(d+k),exist_ok=True);open(d+k,'wb').write(get(u))
def pack():
    from PIL import Image
    n=512
    for suf,f in(('','bldg_rooms.webp'),('_z','bldg_rooms_z.webp')):
        o=Image.new('RGB',(n,n*len(ORDER)))
        for i,k in enumerate(ORDER):o.paste(Image.open(f'rooms/{k}{suf}.png').convert('L' if suf else 'RGB').resize((n,n),0 if suf else 1),(0,i*n)) # depth unfiltered: no false surfaces between near and far
        o.save(ROOT+'/textures/'+f,quality=84,method=6,lossless=bool(suf))
if __name__=='__main__':
    ROOT=os.path.dirname(os.path.abspath(__file__));os.makedirs(ROOT+'/osm_cache/rooms/rooms',exist_ok=True);os.chdir(ROOT+'/osm_cache/rooms');fetch()
    for n in (sys.argv[1:] or ORDER):
        R.seed(n);clear();MATS.clear();CACHE.clear();W,H,D,f=ROOMS[n];f(W,H,D)
        # daylight through the window
        area(0,-.05,H*.55,W*.96,H*.85,26*W,(.8,.9,1),(math.pi/2,0,0))
        s=bpy.context.scene;cam=bpy.data.cameras.new('c');co=bpy.data.objects.new('c',cam);s.collection.objects.link(co);s.camera=co
        d=EYE*W;co.location=(0,-d,H/2);co.rotation_euler=(math.pi/2,0,0);cam.sensor_fit='HORIZONTAL';cam.sensor_width=36;cam.lens=36*d/W;cam.clip_start=d+.002;cam.clip_end=200
        s.render.resolution_x=768;s.render.resolution_y=round(768*H/W);s.render.resolution_percentage=int(os.environ.get('PCT',100))
        s.render.image_settings.file_format='PNG';s.render.filepath=os.path.abspath(f'rooms/{n}.png');bpy.context.view_layer.use_pass_z=True
        # depth: second render with a camera-space depth material override is simplest across versions
        bpy.ops.render.render(write_still=True)
        m=bpy.data.materials.new('depth');m.use_nodes=True;t=m.node_tree;t.nodes.clear();o=t.nodes.new('ShaderNodeOutputMaterial');e=t.nodes.new('ShaderNodeEmission');g=t.nodes.new('ShaderNodeNewGeometry');sx=t.nodes.new('ShaderNodeSeparateXYZ');dv=t.nodes.new('ShaderNodeMath');dv.operation='DIVIDE';dv.inputs[1].default_value=D
        t.links.new(g.outputs['Position'],sx.inputs[0]);t.links.new(sx.outputs['Y'],dv.inputs[0]);t.links.new(dv.outputs[0],e.inputs[0]);t.links.new(e.outputs[0],o.inputs[0])
        s.view_layers[0].material_override=m;s.cycles.samples=4;s.cycles.use_denoising=False;s.view_settings.view_transform='Raw';s.view_settings.exposure=0;s.render.filepath=os.path.abspath(f'rooms/{n}_z.png');bpy.ops.render.render(write_still=True)
        print('ROOM',n,flush=True)
    if all(os.path.exists(f'rooms/{k}.png') for k in ORDER):pack()
