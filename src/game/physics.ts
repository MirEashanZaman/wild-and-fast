import initJoltModule from 'jolt-physics';
import type JoltTypes from 'jolt-physics';

export type JoltAPI = typeof JoltTypes;

export const LAYER_NON_MOVING = 0;
export const LAYER_MOVING = 1;
const NUM_OBJECT_LAYERS = 2;

let cachedJoltPromise: Promise<JoltAPI> | null = null;

/** Initializes JoltPhysics WASM once and caches the module across engine restarts */
export function initJolt(): Promise<JoltAPI> {
  if (!cachedJoltPromise) {
    cachedJoltPromise = initJoltModule() as Promise<JoltAPI>;
  }
  return cachedJoltPromise;
}

/**
 * Clean JoltPhysics world wrapper managing Object/BroadPhase collision layers,
 * static terrain & obstacle bodies, vehicle constraints, and WASM memory teardown.
 */
export class JoltPhysicsWorld {
  public readonly jolt: JoltAPI;
  public readonly joltInterface: JoltTypes.JoltInterface;
  public readonly physicsSystem: JoltTypes.PhysicsSystem;
  public readonly bodyInterface: JoltTypes.BodyInterface;

  private staticBodyIds: JoltTypes.BodyID[] = [];
  private disposed = false;

  constructor(jolt: JoltAPI, gravityY = -14.5) {
    this.jolt = jolt;

    const settings = new jolt.JoltSettings();
    settings.mMaxBodies = 4096;
    settings.mMaxBodyPairs = 4096;
    settings.mMaxContactConstraints = 4096;

    // 2 object layers: NON_MOVING (terrain/rocks/gates) & MOVING (player/AI vehicles)
    const objectFilter = new jolt.ObjectLayerPairFilterTable(NUM_OBJECT_LAYERS);
    objectFilter.EnableCollision(LAYER_NON_MOVING, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);

    const bpInterface = new jolt.BroadPhaseLayerInterfaceTable(NUM_OBJECT_LAYERS, 2);
    const bpNonMoving = new jolt.BroadPhaseLayer(0);
    const bpMoving = new jolt.BroadPhaseLayer(1);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_NON_MOVING, bpNonMoving);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, bpMoving);
    jolt.destroy(bpNonMoving);
    jolt.destroy(bpMoving);

    settings.mObjectLayerPairFilter = objectFilter;
    settings.mBroadPhaseLayerInterface = bpInterface;
    settings.mObjectVsBroadPhaseLayerFilter = new jolt.ObjectVsBroadPhaseLayerFilterTable(
      bpInterface,
      2,
      objectFilter,
      NUM_OBJECT_LAYERS
    );

    this.joltInterface = new jolt.JoltInterface(settings);
    jolt.destroy(settings);

    this.physicsSystem = this.joltInterface.GetPhysicsSystem();
    this.bodyInterface = this.physicsSystem.GetBodyInterface();

    const gravity = new jolt.Vec3(0, gravityY, 0);
    this.physicsSystem.SetGravity(gravity);
    jolt.destroy(gravity);
  }

  public step(dt: number, collisionSteps = 1) {
    if (this.disposed) return;
    this.joltInterface.Step(dt, collisionSteps);
  }

  /** Builds a static Jolt MeshShape trimesh collider for the desert dune terrain */
  public addStaticTrimesh(
    vertices: Float32Array,
    indices: Uint32Array,
    friction = 1.05,
    restitution = 0.04
  ): JoltTypes.BodyID {
    const j = this.jolt;
    const triList = new j.TriangleList();
    const triCount = Math.floor(indices.length / 3);
    triList.resize(triCount);

    for (let i = 0; i < triCount; i++) {
      const i0 = indices[i * 3] * 3;
      const i1 = indices[i * 3 + 1] * 3;
      const i2 = indices[i * 3 + 2] * 3;
      const tri = triList.at(i);
      const v1 = tri.get_mV(0);
      v1.x = vertices[i0];
      v1.y = vertices[i0 + 1];
      v1.z = vertices[i0 + 2];
      const v2 = tri.get_mV(1);
      v2.x = vertices[i1];
      v2.y = vertices[i1 + 1];
      v2.z = vertices[i1 + 2];
      const v3 = tri.get_mV(2);
      v3.x = vertices[i2];
      v3.y = vertices[i2 + 1];
      v3.z = vertices[i2 + 2];
    }

    const matList = new j.PhysicsMaterialList();
    const meshSettings = new j.MeshShapeSettings(triList, matList);
    const shapeResult = meshSettings.Create();
    const shape = shapeResult.Get();

    const pos = new j.RVec3(0, 0, 0);
    const rot = new j.Quat(0, 0, 0, 1);
    const bodySettings = new j.BodyCreationSettings(
      shape,
      pos,
      rot,
      j.EMotionType_Static,
      LAYER_NON_MOVING
    );
    bodySettings.mFriction = friction;
    bodySettings.mRestitution = restitution;

    const bodyId = this.bodyInterface.CreateAndAddBody(bodySettings, j.EActivation_DontActivate);
    this.staticBodyIds.push(bodyId);

    j.destroy(bodySettings);
    j.destroy(pos);
    j.destroy(rot);
    j.destroy(meshSettings);
    j.destroy(matList);
    j.destroy(triList);

    return bodyId;
  }

  public addStaticCylinder(
    x: number,
    y: number,
    z: number,
    halfHeight: number,
    radius: number,
    friction = 0.45,
    restitution = 0.22
  ): JoltTypes.BodyID {
    const j = this.jolt;
    const shape = new j.CylinderShape(halfHeight, radius, 0.05);
    const pos = new j.RVec3(x, y, z);
    const rot = new j.Quat(0, 0, 0, 1);
    const settings = new j.BodyCreationSettings(
      shape,
      pos,
      rot,
      j.EMotionType_Static,
      LAYER_NON_MOVING
    );
    settings.mFriction = friction;
    settings.mRestitution = restitution;

    const bodyId = this.bodyInterface.CreateAndAddBody(settings, j.EActivation_DontActivate);
    this.staticBodyIds.push(bodyId);

    j.destroy(settings);
    j.destroy(pos);
    j.destroy(rot);
    return bodyId;
  }

  public addStaticSphere(
    x: number,
    y: number,
    z: number,
    radius: number,
    friction = 0.5,
    restitution = 0.2
  ): JoltTypes.BodyID {
    const j = this.jolt;
    const shape = new j.SphereShape(radius);
    const pos = new j.RVec3(x, y, z);
    const rot = new j.Quat(0, 0, 0, 1);
    const settings = new j.BodyCreationSettings(
      shape,
      pos,
      rot,
      j.EMotionType_Static,
      LAYER_NON_MOVING
    );
    settings.mFriction = friction;
    settings.mRestitution = restitution;

    const bodyId = this.bodyInterface.CreateAndAddBody(settings, j.EActivation_DontActivate);
    this.staticBodyIds.push(bodyId);

    j.destroy(settings);
    j.destroy(pos);
    j.destroy(rot);
    return bodyId;
  }

  public addStaticBox(
    x: number,
    y: number,
    z: number,
    hx: number,
    hy: number,
    hz: number,
    yawRad: number,
    friction = 0.45,
    restitution = 0.25
  ): JoltTypes.BodyID {
    const j = this.jolt;
    const halfExt = new j.Vec3(hx, hy, hz);
    const shape = new j.BoxShape(halfExt, 0.05);
    const pos = new j.RVec3(x, y, z);
    const halfYaw = yawRad * 0.5;
    const rot = new j.Quat(0, Math.sin(halfYaw), 0, Math.cos(halfYaw));

    const settings = new j.BodyCreationSettings(
      shape,
      pos,
      rot,
      j.EMotionType_Static,
      LAYER_NON_MOVING
    );
    settings.mFriction = friction;
    settings.mRestitution = restitution;

    const bodyId = this.bodyInterface.CreateAndAddBody(settings, j.EActivation_DontActivate);
    this.staticBodyIds.push(bodyId);

    j.destroy(settings);
    j.destroy(pos);
    j.destroy(rot);
    j.destroy(halfExt);
    return bodyId;
  }

  public dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const id of this.staticBodyIds) {
      if (this.bodyInterface.IsAdded(id)) {
        this.bodyInterface.RemoveBody(id);
      }
      this.bodyInterface.DestroyBody(id);
    }
    this.staticBodyIds = [];
    this.jolt.destroy(this.joltInterface);
  }
}
