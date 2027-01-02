import initJoltModule from 'jolt-physics';
import type JoltTypes from 'jolt-physics';

export type JoltAPI = typeof JoltTypes;

export const LAYER_TERRAIN = 0;
export const LAYER_NON_MOVING = LAYER_TERRAIN;
export const LAYER_OBSTACLE = 1;
export const LAYER_MOVING = 2;
export const LAYER_WHEEL_CAST = 3;
const NUM_OBJECT_LAYERS = 4;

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

  private staticBodyIds: number[] = [];
  private disposed = false;

  constructor(jolt: JoltAPI, gravityY = -17.5) {
    this.jolt = jolt;

    const settings = new jolt.JoltSettings();
    settings.mMaxBodies = 4096;
    settings.mMaxBodyPairs = 4096;
    settings.mMaxContactConstraints = 4096;

    // 4 object layers:
    // - TERRAIN (0): ground/road mesh
    // - OBSTACLE (1): rocks, gates, barriers, trees, buildings, fences
    // - MOVING (2): player & AI vehicle chassis (collides with terrain, obstacles, and other cars)
    // - WHEEL_CAST (3): wheel suspension raycasts — ONLY hits TERRAIN so props/gates/cars NEVER launch wheels!
    const objectFilter = new jolt.ObjectLayerPairFilterTable(NUM_OBJECT_LAYERS);
    objectFilter.EnableCollision(LAYER_TERRAIN, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_OBSTACLE, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_TERRAIN, LAYER_WHEEL_CAST);

    const bpInterface = new jolt.BroadPhaseLayerInterfaceTable(NUM_OBJECT_LAYERS, 2);
    const bpNonMoving = new jolt.BroadPhaseLayer(0);
    const bpMoving = new jolt.BroadPhaseLayer(1);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_TERRAIN, bpNonMoving);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_OBSTACLE, bpNonMoving);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, bpMoving);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_WHEEL_CAST, bpMoving);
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
  ): number {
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

    const rawId = this.bodyInterface.CreateAndAddBody(bodySettings, j.EActivation_DontActivate);
    const idNum = rawId.GetIndexAndSequenceNumber();
    this.staticBodyIds.push(idNum);

    j.destroy(bodySettings);
    j.destroy(pos);
    j.destroy(rot);
    j.destroy(meshSettings);
    j.destroy(matList);
    j.destroy(triList);

    return idNum;
  }

  public addStaticCylinder(
    x: number,
    y: number,
    z: number,
    halfHeight: number,
    radius: number,
    friction = 0.38,
    restitution = 0.04
  ): number {
    const j = this.jolt;
    const shape = new j.CylinderShape(halfHeight, radius, 0.05);
    const pos = new j.RVec3(x, y, z);
    const rot = new j.Quat(0, 0, 0, 1);
    const settings = new j.BodyCreationSettings(
      shape,
      pos,
      rot,
      j.EMotionType_Static,
      LAYER_OBSTACLE
    );
    settings.mFriction = friction;
    settings.mRestitution = restitution;

    const rawId = this.bodyInterface.CreateAndAddBody(settings, j.EActivation_DontActivate);
    const idNum = rawId.GetIndexAndSequenceNumber();
    this.staticBodyIds.push(idNum);

    j.destroy(settings);
    j.destroy(pos);
    j.destroy(rot);
    return idNum;
  }

  public addStaticSphere(
    x: number,
    y: number,
    z: number,
    radius: number,
    friction = 0.38,
    restitution = 0.04
  ): number {
    const j = this.jolt;
    const shape = new j.SphereShape(radius);
    const pos = new j.RVec3(x, y, z);
    const rot = new j.Quat(0, 0, 0, 1);
    const settings = new j.BodyCreationSettings(
      shape,
      pos,
      rot,
      j.EMotionType_Static,
      LAYER_OBSTACLE
    );
    settings.mFriction = friction;
    settings.mRestitution = restitution;

    const rawId = this.bodyInterface.CreateAndAddBody(settings, j.EActivation_DontActivate);
    const idNum = rawId.GetIndexAndSequenceNumber();
    this.staticBodyIds.push(idNum);

    j.destroy(settings);
    j.destroy(pos);
    j.destroy(rot);
    return idNum;
  }

  public addStaticBox(
    x: number,
    y: number,
    z: number,
    hx: number,
    hy: number,
    hz: number,
    yawRad: number,
    friction = 0.38,
    restitution = 0.04
  ): number {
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
      LAYER_OBSTACLE
    );
    settings.mFriction = friction;
    settings.mRestitution = restitution;

    const rawId = this.bodyInterface.CreateAndAddBody(settings, j.EActivation_DontActivate);
    const idNum = rawId.GetIndexAndSequenceNumber();
    this.staticBodyIds.push(idNum);

    j.destroy(settings);
    j.destroy(pos);
    j.destroy(rot);
    j.destroy(halfExt);
    return idNum;
  }

  /** Removes and destroys a specific batch of static bodies (used when unloading a map) */
  public removeStaticBodies(ids: number[]) {
    if (this.disposed || ids.length === 0) return;
    const j = this.jolt;
    const removeSet = new Set(ids);
    for (const idNum of ids) {
      const bid = new j.BodyID(idNum);
      if (this.bodyInterface.IsAdded(bid)) {
        this.bodyInterface.RemoveBody(bid);
      }
      this.bodyInterface.DestroyBody(bid);
      j.destroy(bid);
    }
    this.staticBodyIds = this.staticBodyIds.filter((id) => !removeSet.has(id));
  }

  public dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const j = this.jolt;
    for (const idNum of this.staticBodyIds) {
      const bid = new j.BodyID(idNum);
      if (this.bodyInterface.IsAdded(bid)) {
        this.bodyInterface.RemoveBody(bid);
      }
      this.bodyInterface.DestroyBody(bid);
      j.destroy(bid);
    }
    this.staticBodyIds = [];
    this.jolt.destroy(this.joltInterface);
  }
}
