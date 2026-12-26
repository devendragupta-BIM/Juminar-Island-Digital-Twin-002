/**
 * BLENDER DIGITAL TWIN BRIDGE — Jumeirah Islands Villa 003
 * Replaces ONLY the procedural Three.js 3D model with the exported Blender GLB (models/jumeirah_villa.glb)
 * while preserving 100% of existing UI, /portal Vision AI sync, AI Assistant, cameras, minimap,
 * solar lighting, phase toggles, floor isolation, exploded BIM, and Dynamic People System.
 */
(function () {
  'use strict';

  const GLB_URL = 'models/jumeirah_villa.glb?v=1.1';

  const state = {
    source: 'blender',
    loaded: false,
    loading: false,
    constructionVisible: true,
    craneVisible: true,
    workersVisible: false,
    carVisible: true,
    poolWaterVisible: true,
    craneSlewNode: null,
    craneRootNode: null,
    craneBaseRotY: 0,
    craneManualAngle: null,
    craneTargetAngle: null,
    craneTrolleyNode: null,
    craneCableNode: null,
    craneHookNode: null,
    craneTrolleyCurrentX: 13.5,
    craneTrolleyTargetX: 13.5,
    craneSlewRafId: null,
    workerRoots: [],
    carRoot: null,
    carHomePos: null,
    carHomeRotY: 0,
    carAnimRafId: null,
    poolWaterNode: null,
    constructionNodes: [],
    vehicleNodes: [],
    floorBuckets: { basement: [], ground: [], first: [], roof: [] },
    floorBaseY: new Map(),
    explodeFactor: 0,
    blenderGroup: null
  };

  // NaN-free equirectangular CanvasTexture sky gradient -> PMREM -> scene.environment (Three.js r128 safe)
  function installSkyEnvironment(scene, renderer) {
    if (!renderer || !THREE.PMREMGenerator) return;
    try {
      const c = document.createElement('canvas');
      c.width = 512;
      c.height = 256;
      const ctx = c.getContext('2d');
      const grad = ctx.createLinearGradient(0, 0, 0, 256);
      grad.addColorStop(0.00, '#1e5ba8');
      grad.addColorStop(0.35, '#68a4df');
      grad.addColorStop(0.50, '#d8e8f8');
      grad.addColorStop(0.53, '#b8a995');
      grad.addColorStop(1.00, '#4d463c');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 512, 256);

      // Soft warm sun glow spot
      const sun = ctx.createRadialGradient(340, 72, 2, 340, 72, 58);
      sun.addColorStop(0.0, 'rgba(255, 250, 232, 0.95)');
      sun.addColorStop(0.3, 'rgba(255, 235, 195, 0.45)');
      sun.addColorStop(1.0, 'rgba(255, 225, 175, 0.0)');
      ctx.fillStyle = sun;
      ctx.fillRect(280, 14, 120, 120);

      const tex = new THREE.CanvasTexture(c);
      tex.mapping = THREE.EquirectangularReflectionMapping;
      if (THREE.sRGBEncoding) tex.encoding = THREE.sRGBEncoding;

      const pmrem = new THREE.PMREMGenerator(renderer);
      pmrem.compileEquirectangularShader();
      const rt = pmrem.fromEquirectangular(tex);
      scene.environment = rt.texture;
      tex.dispose();
      pmrem.dispose();
    } catch (e) {
      console.warn('[BlenderBridge] Could not install PMREM environment:', e);
    }
  }

  function setProceduralVisible(visible) {
    const mb = window.modelBuilder;
    if (!mb) return;

    if (mb.groups) {
      Object.values(mb.groups).forEach((g) => {
        if (g) g.visible = visible;
      });
    }
    if (mb.floors) {
      Object.values(mb.floors).forEach((f) => {
        if (f) f.visible = visible;
      });
    }
    if (mb.carportCarsGroup) mb.carportCarsGroup.visible = visible;
    if (mb.carportCarMesh) mb.carportCarMesh.visible = visible;
    if (mb.siteTruck) mb.siteTruck.visible = visible;
    if (mb.waterfallMesh) mb.waterfallMesh.visible = visible;
    if (mb.mistParticles) mb.mistParticles.visible = visible;

    const scene = window.scene;
    const lm = window.lightingManager;
    const cm = window.cameraManager;
    if (scene && scene.children) {
      scene.children.forEach((child) => {
        if (!child) return;
        if (child === state.blenderGroup) return;
        if (child.isLight) return;
        if (lm && child === lm.skyDome) return;
        if (cm && (child === cm.cameraGroup || child === cm.nodeGroup || child === cm.pinsGroup || child === cm.frustumsGroup || child === cm.labelsGroup)) return;
        if (child.name) {
          if (
            child.name.includes('assistant') ||
            child.name.includes('highlight') ||
            child.name.includes('measure') ||
            child.name === 'ppl_root' ||
            child.name === 'ppl_instanced'
          ) {
            return;
          }
        }
        if (child.isGroup || child.isMesh) {
          if (visible) {
            if (child.userData.__bbHiddenByGLB) {
              child.visible = true;
              delete child.userData.__bbHiddenByGLB;
            }
          } else if (child.visible) {
            child.userData.__bbHiddenByGLB = true;
            child.visible = false;
          }
        }
      });
    }
  }

  function loadBlenderGLB(onReady) {
    if (state.loaded) {
      if (onReady) onReady(state.blenderGroup);
      return;
    }
    if (state.loading) return;
    if (!THREE.GLTFLoader) {
      console.error('[BlenderBridge] THREE.GLTFLoader is not loaded.');
      return;
    }
    const scene = window.scene;
    const mb = window.modelBuilder;
    if (!scene) return;

    state.loading = true;

    const loader = new THREE.GLTFLoader();
    loader.load(
      GLB_URL,
      (gltf) => {
        const root = gltf.scene;
        root.name = 'Blender_Jumeirah_Villa_GLB';
        root.position.set(0, 0, 0);

        const clipPlanes = mb && mb.activeClipPlanes ? mb.activeClipPlanes : [];
        // Raise default section-cut clipping planes so the 20m+ Tower Crane is never sliced off
        if (mb && mb.clipPlaneY && mb.clipPlaneY.constant <= 12.5) {
          mb.clipPlaneY.constant = 45.0;
        }
        if (mb && mb.clipPlaneX && mb.clipPlaneX.constant <= 16.5) {
          mb.clipPlaneX.constant = 45.0;
        }

        // Locate Dark_Wood_Clad material inside the GLB so Roof_Penthouse_Box matches the real site cladding
        let darkWoodMat = null;
        root.traverse((obj) => {
          if (obj.isMesh && !darkWoodMat) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            mats.forEach((m) => {
              if (m && m.name && m.name.includes('Dark_Wood_Clad')) {
                darkWoodMat = m;
              }
            });
          }
        });

        // Build subtle vertical fluted walnut texture for the upper penthouse crown box
        let flutedWoodMat = null;
        if (darkWoodMat) {
          flutedWoodMat = darkWoodMat.clone();
          flutedWoodMat.name = 'Roof_Penthouse_Fluted_Wood';
          const wc = document.createElement('canvas');
          wc.width = 256;
          wc.height = 256;
          const wctx = wc.getContext('2d');
          wctx.fillStyle = '#4e3524';
          wctx.fillRect(0, 0, 256, 256);
          for (let x = 0; x < 256; x += 8) {
            wctx.fillStyle = '#332014';
            wctx.fillRect(x, 0, 2, 256);
            wctx.fillStyle = '#63432e';
            wctx.fillRect(x + 2, 0, 5, 256);
            wctx.fillStyle = '#3e291b';
            wctx.fillRect(x + 7, 0, 1, 256);
          }
          const woodTex = new THREE.CanvasTexture(wc);
          woodTex.wrapS = THREE.RepeatWrapping;
          woodTex.wrapT = THREE.RepeatWrapping;
          woodTex.repeat.set(6, 1);
          if (THREE.sRGBEncoding) woodTex.encoding = THREE.sRGBEncoding;
          flutedWoodMat.map = woodTex;
          flutedWoodMat.color = new THREE.Color(0xffffff);
          flutedWoodMat.roughness = 0.65;
          flutedWoodMat.metalness = 0.08;
        }

        root.traverse((obj) => {
          if (!obj.name) return;

          // Match Roof_Penthouse_Box cladding to the dark vertical fluted wood seen in site photos/render
          if (obj.name === 'Roof_Penthouse_Box' && flutedWoodMat) {
            obj.traverse((child) => {
              if (child.isMesh) {
                child.material = flutedWoodMat.clone();
              }
            });
          }

          const isCranePart =
            obj.name.startsWith('Tower_Crane_') ||
            obj.name.startsWith('Crane_') ||
            obj.name.startsWith('Cable_');

          if (obj.name === 'Tower_Crane_Slew') {
            state.craneSlewNode = obj;
            state.craneBaseRotY = obj.rotation.y;
            state.craneTargetAngle = obj.rotation.y;
          }
          if (obj.name === 'Tower_Crane_Root') {
            state.craneRootNode = obj;
          }
          if (obj.name === 'Crane_Trolley') {
            state.craneTrolleyNode = obj;
            state.craneTrolleyCurrentX = obj.position.x;
            state.craneTrolleyTargetX = obj.position.x;
          }
          if (obj.name === 'Crane_HoistCable') {
            state.craneCableNode = obj;
          }
          if (obj.name === 'Crane_HookBlock') {
            state.craneHookNode = obj;
          }
          if (obj.name.startsWith('Worker_') && obj.parent === root) {
            state.workerRoots.push(obj);
          }
          if (obj.name === 'Parked_Range_Rover_SUV') {
            state.carRoot = obj;
            state.carHomePos = obj.position.clone();
            state.carHomeRotY = obj.rotation.y;
          }
          if (obj.name === 'Pool_Water_Surface') {
            state.poolWaterNode = obj;
          }
          if (obj.name.startsWith('Worker_') || isCranePart) {
            state.constructionNodes.push(obj);
          }
          if (obj.name.startsWith('Parked_Range_Rover') || obj.name.startsWith('SUV_')) {
            state.vehicleNodes.push(obj);
          }

          // Bucket top-level Blender objects by BIM floor for Isolate Floor & Exploded BIM
          if (obj.parent === root) {
            const nm = obj.name;
            let bucket = null;
            if (nm.startsWith('Roof_')) bucket = 'roof';
            else if (nm.startsWith('FF_')) bucket = 'first';
            else if (
              nm.startsWith('GF_') ||
              nm.startsWith('Carport_') ||
              nm.startsWith('Foyer_') ||
              nm.startsWith('Main_Door_') ||
              nm.startsWith('Main_Pull_') ||
              nm.startsWith('Side_Slit_')
            ) {
              bucket = 'ground';
            } else if (nm.startsWith('LG_') || nm.startsWith('Pool_')) {
              bucket = 'basement';
            }
            if (bucket) {
              state.floorBuckets[bucket].push(obj);
              state.floorBaseY.set(obj.uuid, obj.position.y);
            }
          }

          // Eliminate Z-fighting / flickering at the villa entrance & front paving planes
          if (obj.name === 'Front_Walkway') {
            obj.position.y += 0.03;
          } else if (obj.name === 'Front_Lawn_Near' || obj.name === 'Front_Lawn_Outer') {
            obj.position.y -= 0.015;
          } else if (obj.name === 'Main_Door_L' || obj.name === 'Main_Door_R') {
            obj.position.z -= 0.02;
          }

          if (obj.isMesh) {
            obj.castShadow = !obj.name.includes('Glass') && !obj.name.includes('Water') && !obj.name.includes('Lagoon');
            obj.receiveShadow = true;

            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            mats.forEach((m) => {
              if (!m) return;
              // Never clip Tower Crane parts
              if (clipPlanes.length > 0 && !isCranePart) {
                m.clippingPlanes = clipPlanes;
                m.clipShadows = true;
              } else {
                m.clippingPlanes = [];
              }
              if (m.name && (m.name.includes('Warm_Paving') || m.name.includes('Asphalt_Paver') || m.name.includes('Grey_Concrete') || m.name.includes('Lush_Lawn'))) {
                m.polygonOffset = true;
                m.polygonOffsetFactor = m.name.includes('Warm_Paving') ? -1 : 1;
                m.polygonOffsetUnits = m.name.includes('Warm_Paving') ? -1 : 1;
              }
              if (m.name && (m.name.includes('Glass') || m.name.includes('Water') || m.name.includes('Pool_Mosaic'))) {
                m.envMapIntensity = 1.25;
                if (m.name.includes('Balustrade_Glass')) {
                  m.transparent = true;
                  m.opacity = 0.30;
                  m.depthWrite = false;
                } else if (m.name.includes('Bronze_Glass')) {
                  m.transparent = true;
                  m.opacity = 0.62;
                  m.roughness = 0.08;
                  m.depthWrite = false;
                } else if (m.name.includes('Pool_Water')) {
                  // Replace Blender's unbaked white water with vibrant luxury cyan-turquoise water + caustic texture
                  const pc = document.createElement('canvas');
                  pc.width = 256;
                  pc.height = 256;
                  const pctx = pc.getContext('2d');
                  const pgrad = pctx.createLinearGradient(0, 0, 256, 256);
                  pgrad.addColorStop(0.0, '#06b6d4');
                  pgrad.addColorStop(0.5, '#22d3ee');
                  pgrad.addColorStop(1.0, '#0891b2');
                  pctx.fillStyle = pgrad;
                  pctx.fillRect(0, 0, 256, 256);
                  pctx.strokeStyle = 'rgba(224, 247, 255, 0.35)';
                  pctx.lineWidth = 3;
                  for (let i = 0; i < 18; i++) {
                    pctx.beginPath();
                    const y0 = (i * 15) % 256;
                    pctx.moveTo(0, y0);
                    pctx.bezierCurveTo(64, y0 + 18, 192, y0 - 18, 256, y0);
                    pctx.stroke();
                  }
                  const waterTex = new THREE.CanvasTexture(pc);
                  waterTex.wrapS = THREE.RepeatWrapping;
                  waterTex.wrapT = THREE.RepeatWrapping;
                  waterTex.repeat.set(2, 4);
                  if (THREE.sRGBEncoding) waterTex.encoding = THREE.sRGBEncoding;

                  m.map = waterTex;
                  m.color = new THREE.Color(0x22d3ee);
                  m.emissive = new THREE.Color(0x0284c7);
                  m.emissiveIntensity = 0.28;
                  m.transparent = true;
                  m.opacity = 0.78;
                  m.roughness = 0.05;
                  m.metalness = 0.18;
                  m.envMapIntensity = 1.6;
                  m.depthWrite = false;
                  m.side = THREE.DoubleSide;
                  m.polygonOffset = true;
                  m.polygonOffsetFactor = -2;
                  m.polygonOffsetUnits = -2;
                } else if (m.name.includes('Pool_Mosaic')) {
                  // Crisp cyan mosaic tile texture on pool floor, walls & steps
                  const mc = document.createElement('canvas');
                  mc.width = 128;
                  mc.height = 128;
                  const mctx = mc.getContext('2d');
                  mctx.fillStyle = '#0e7490';
                  mctx.fillRect(0, 0, 128, 128);
                  for (let x = 0; x < 128; x += 16) {
                    for (let y = 0; y < 128; y += 16) {
                      const shades = ['#0891b2', '#06b6d4', '#0e7490', '#22d3ee'];
                      mctx.fillStyle = shades[(x / 16 + y / 16 * 3) % shades.length];
                      mctx.fillRect(x + 1, y + 1, 14, 14);
                    }
                  }
                  const mosaicTex = new THREE.CanvasTexture(mc);
                  mosaicTex.wrapS = THREE.RepeatWrapping;
                  mosaicTex.wrapT = THREE.RepeatWrapping;
                  mosaicTex.repeat.set(4, 8);
                  if (THREE.sRGBEncoding) mosaicTex.encoding = THREE.sRGBEncoding;

                  m.map = mosaicTex;
                  m.color = new THREE.Color(0xffffff);
                  m.roughness = 0.22;
                  m.metalness = 0.05;
                } else if (m.name.includes('Lagoon_Water')) {
                  // Deep realistic emerald-teal Jumeirah Islands lagoon water (replacing unbaked white)
                  m.color = new THREE.Color(0x0f5f73);
                  m.emissive = new THREE.Color(0x063744);
                  m.emissiveIntensity = 0.15;
                  m.transparent = true;
                  m.opacity = 0.90;
                  m.roughness = 0.08;
                  m.metalness = 0.22;
                  m.envMapIntensity = 1.3;
                }
              } else if (m.name && m.name.includes('SUV_Black_Paint')) {
                m.roughness = 0.12;
                m.metalness = 0.82;
                m.envMapIntensity = 1.35;
              } else {
                m.envMapIntensity = 0.65;
              }
              m.needsUpdate = true;
            });
          }
        });

        // Frame the Blender GLB Villa + FULL Tower Crane cathead/jib cleanly below the floating toolbar
        const controls = window.controls || (window.cameraManager && window.cameraManager.controls);
        if (window.camera && controls) {
          window.camera.position.set(-21.0, 10.5, 40.0);
          controls.target.set(0.5, 7.2, -1.0);
          controls.update();
        }

        root.visible = state.source === 'blender';
        scene.add(root);
        state.blenderGroup = root;
        state.loaded = true;
        state.loading = false;

        // Ensure 3D Camera Station markers (cameraGroup) stay visible
        const cm = window.cameraManager;
        if (cm && cm.cameraGroup) cm.cameraGroup.visible = true;

        setProceduralVisible(false);
        applyConstructionVisibility();
        if (onReady) onReady(root);
        console.log('[BlenderBridge] Loaded models/jumeirah_villa.glb successfully.', {
          crane: !!state.craneRootNode,
          slew: !!state.craneSlewNode,
          workers: state.workerRoots.length,
          car: !!state.carRoot,
          poolWater: !!state.poolWaterNode,
          floors: {
            roof: state.floorBuckets.roof.length,
            first: state.floorBuckets.first.length,
            ground: state.floorBuckets.ground.length,
            basement: state.floorBuckets.basement.length
          }
        });
      },
      undefined,
      (err) => {
        state.loading = false;
        console.error('[BlenderBridge] Failed to load GLB:', err);
      }
    );
  }

  function applyConstructionVisibility() {
    if (state.craneRootNode) state.craneRootNode.visible = state.constructionVisible && state.craneVisible;
    state.workerRoots.forEach((w) => {
      w.visible = state.constructionVisible && state.workersVisible;
    });
    if (state.carRoot) state.carRoot.visible = state.carVisible;
    if (state.poolWaterNode) state.poolWaterNode.visible = state.poolWaterVisible;
  }

  function applyFloorIsolation(floorName) {
    Object.entries(state.floorBuckets).forEach(([key, objs]) => {
      const show = floorName === 'all' || key === floorName;
      objs.forEach((o) => { o.visible = show; });
    });
  }

  function applyExplodeFactor(factor) {
    state.explodeFactor = factor;
    const offsets = { roof: 10.0, first: 5.0, ground: 0.0, basement: -3.5 };
    Object.entries(state.floorBuckets).forEach(([key, objs]) => {
      const dy = (offsets[key] || 0) * factor;
      objs.forEach((o) => {
        const baseY = state.floorBaseY.get(o.uuid);
        if (baseY !== undefined) o.position.y = baseY + dy;
      });
    });
  }

  function animateGLBCar(direction, duration) {
    if (!state.carRoot || !state.carHomePos) return;
    if (state.carAnimRafId) {
      cancelAnimationFrame(state.carAnimRafId);
      state.carAnimRafId = null;
    }

    const car = state.carRoot;
    const home = state.carHomePos;
    const dur = duration || 4500;

    // Dead-center through the 5.5m wide OPEN driveway gate (between Pedestrian_Gate X=7.24 and Front_Pillar_13.8 / Driveway_Gate X=12.75)
    const enterPoints = [
      new THREE.Vector3(10.0, home.y, 24.0),
      new THREE.Vector3( 9.0, home.y, 19.5),
      new THREE.Vector3( 7.8, home.y, 15.2),
      new THREE.Vector3(home.x, home.y, home.z)
    ];

    const curvePoints = direction === 'enter' ? enterPoints : enterPoints.slice().reverse();
    const curve = new THREE.CatmullRomCurve3(curvePoints, false, 'centripetal', 0.5);

    state.carVisible = true;
    car.visible = true;
    car.position.copy(curve.getPoint(0));

    function shortestAngleDiff(from, to) {
      let d = (to - from) % (Math.PI * 2);
      if (d > Math.PI) d -= Math.PI * 2;
      if (d < -Math.PI) d += Math.PI * 2;
      return d;
    }

    const start = performance.now();
    function step(now) {
      const t = Math.min((now - start) / dur, 1);
      // Smooth easeInOutSine for gentle start and braking into the bay
      const e = 0.5 - 0.5 * Math.cos(Math.PI * t);

      const pos = curve.getPoint(e);
      const tangent = curve.getTangent(e);
      car.position.copy(pos);

      // SUV local front (-Z) has headlights/grille, rear (+Z) has taillights/plate.
      // Drive forward (front aligned to tangent) on enter; reverse out (rear aligned to tangent) on exit.
      if (tangent.lengthSq() > 0.0001) {
        let targetYaw = direction === 'enter'
          ? Math.atan2(-tangent.x, -tangent.z)
          : Math.atan2(tangent.x, tangent.z);

        // Smoothly settle yaw into parked alignment on the final 25% of entry (zero snap!)
        if (direction === 'enter' && t > 0.75) {
          const blend = (t - 0.75) / 0.25;
          targetYaw = targetYaw + shortestAngleDiff(targetYaw, state.carHomeRotY) * blend;
        }
        car.rotation.y = targetYaw;
      }

      if (t < 1) {
        state.carAnimRafId = requestAnimationFrame(step);
      } else {
        state.carAnimRafId = null;
        if (direction === 'exit') {
          state.carVisible = false;
          car.visible = false;
          car.position.copy(home);
          car.rotation.y = state.carHomeRotY;
        } else {
          car.position.copy(home);
          car.rotation.y = state.carHomeRotY;
        }
      }
    }
    state.carAnimRafId = requestAnimationFrame(step);
  }

  function setGLBCraneSlew(angleDeg) {
    if (!state.craneSlewNode) return;
    const targetRad = state.craneBaseRotY + THREE.MathUtils.degToRad(angleDeg);
    state.craneManualAngle = targetRad;
    state.craneTargetAngle = targetRad;
  }

  function setGLBCraneTrolley(ratio) {
    const r = Math.max(0, Math.min(1, Number(ratio) || 0));
    // Yellow jib cross-beams span X = 2.0m .. 20.0m inside Tower_Crane_Slew
    state.craneTrolleyTargetX = 2.5 + r * 17.5;
  }

  function syncVisionState(sceneState, threshold = 0.75) {
    if (!sceneState) return;
    if (sceneState.car_in_carport !== undefined) {
      state.carVisible = !!(
        sceneState.car_in_carport &&
        (sceneState.car_in_carport_conf === undefined || sceneState.car_in_carport_conf >= threshold)
      );
    }
    if (sceneState.workers_present !== undefined) {
      state.workersVisible = !!(
        sceneState.workers_present &&
        (sceneState.workers_present_conf === undefined || sceneState.workers_present_conf >= threshold)
      );
    }
    if (sceneState.crane_active !== undefined) {
      state.craneVisible = !!(
        sceneState.crane_active &&
        (sceneState.crane_active_conf === undefined || sceneState.crane_active_conf >= threshold)
      );
    }
    if (sceneState.pool_has_water !== undefined) {
      state.poolWaterVisible = !!(
        sceneState.pool_has_water &&
        (sceneState.pool_has_water_conf === undefined || sceneState.pool_has_water_conf >= threshold)
      );
    }
    applyConstructionVisibility();
  }

  let lastSyncSig = '';
  let lastSyncTime = 0;

  function handleSyncMessage(data) {
    if (!data || state.source !== 'blender') return;

    // Deduplicate identical messages sent simultaneously via BOTH postMessage AND BroadcastChannel
    if (data.type === 'TWIN_ANIM') {
      const sig = `${data.action}:${JSON.stringify(data.payload || {})}`;
      const now = performance.now();
      if (sig === lastSyncSig && now - lastSyncTime < 80) return;
      lastSyncSig = sig;
      lastSyncTime = now;
    }

    if (data.type === 'NEW_SITE_PHOTO' && data.sceneState) {
      syncVisionState(data.sceneState);
      return;
    }

    if (data.type === 'TWIN_ANIM') {
      const action = data.action;
      const payload = data.payload || {};
      if (action === 'ANIM_CAR_SNAP') {
        state.carVisible = !!payload.visible;
        if (state.carRoot && state.carHomePos) {
          state.carRoot.position.copy(state.carHomePos);
          state.carRoot.rotation.y = state.carHomeRotY;
        }
        applyConstructionVisibility();
      } else if (action === 'ANIM_CAR_POSITION') {
        if (payload.visible !== undefined) {
          state.carVisible = !!payload.visible;
          applyConstructionVisibility();
        }
      } else if (action === 'ANIM_CAR_MOVE') {
        const isExit = (payload.toZ || 0) > (payload.fromZ || 0);
        animateGLBCar(isExit ? 'exit' : 'enter', payload.duration || 3000);
      } else if (action === 'ANIM_WORKER_PULSE') {
        state.workersVisible = !!payload.active;
        applyConstructionVisibility();
      } else if (action === 'ANIM_POOL_FILL') {
        state.poolWaterVisible = !!payload.fill;
        applyConstructionVisibility();
      } else if (action === 'ANIM_CRANE_SLEW') {
        if (payload.angle !== undefined) {
          setGLBCraneSlew(Number(payload.angle) || 0, payload.duration !== undefined ? Number(payload.duration) : 600);
        }
        if (payload.trolley !== undefined) {
          setGLBCraneTrolley(Number(payload.trolley));
        }
      }
      return;
    }

    if (data.sceneState) {
      syncVisionState(data.sceneState);
    } else if (data.state) {
      syncVisionState(data.state);
    } else if (data.car_in_carport !== undefined) {
      syncVisionState(data);
    }
  }

  function setModelSource(source) {
    state.source = source === 'blender' ? 'blender' : 'procedural';
    if (state.source === 'blender') {
      setProceduralVisible(false);
      loadBlenderGLB(() => {
        if (state.blenderGroup) state.blenderGroup.visible = true;
        setProceduralVisible(false);
      });
      if (state.loaded && state.blenderGroup) {
        state.blenderGroup.visible = true;
      }
    } else {
      if (state.blenderGroup) state.blenderGroup.visible = false;
      setProceduralVisible(true);
    }
  }

  // Subtle Pool Water roughness ripple + SINGLE smooth loop for manual Tower Crane slew & trolley (ZERO jitter!)
  function startAnimationLoop() {
    function tick(now) {
      if (state.source === 'blender') {
        // Guard against app.js polling/toggleSceneObject re-enabling old procedural crane/workers/car/scaffold
        const scene = window.scene;
        if (scene) {
          ['crane-tower-mesh', 'worker-group-mesh', 'scaffold-mesh', 'carport-car-mesh'].forEach((name) => {
            const obj = scene.getObjectByName(name);
            if (obj && obj.visible) obj.visible = false;
          });
        }
        // Smooth shortest-angle damping for manual crane boom slew
        if (state.craneSlewNode && state.craneTargetAngle !== null) {
          const cur = state.craneSlewNode.rotation.y;
          let delta = (state.craneTargetAngle - cur) % (Math.PI * 2);
          if (delta > Math.PI) delta -= Math.PI * 2;
          if (delta < -Math.PI) delta += Math.PI * 2;
          if (Math.abs(delta) > 0.0005) {
            state.craneSlewNode.rotation.y = cur + delta * 0.14;
          } else {
            state.craneSlewNode.rotation.y = state.craneTargetAngle;
          }
        }
        // Smooth damping for jib trolley + cable + hook along jib rails (2.5m .. 20.0m)
        if (state.craneTrolleyNode) {
          const dx = state.craneTrolleyTargetX - state.craneTrolleyCurrentX;
          if (Math.abs(dx) > 0.001) {
            state.craneTrolleyCurrentX += dx * 0.18;
          } else {
            state.craneTrolleyCurrentX = state.craneTrolleyTargetX;
          }
          const tx = state.craneTrolleyCurrentX;
          state.craneTrolleyNode.position.x = tx;
          if (state.craneCableNode) state.craneCableNode.position.x = tx;
          if (state.craneHookNode) state.craneHookNode.position.x = tx;
        }
        if (state.poolWaterNode && state.poolWaterNode.visible && state.poolWaterNode.material) {
          state.poolWaterNode.material.roughness = 0.05 + 0.025 * Math.sin(now * 0.002);
          if (state.poolWaterNode.material.map) {
            state.poolWaterNode.material.map.offset.x = (now * 0.00003) % 1;
            state.poolWaterNode.material.map.offset.y = (now * 0.00004) % 1;
          }
        }
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  function boot() {
    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      if (window.scene && window.modelBuilder && window.lightingManager && window.lightingManager.renderer) {
        clearInterval(timer);
        installSkyEnvironment(window.scene, window.lightingManager.renderer);
        startAnimationLoop();

        const mb = window.modelBuilder;
        if (mb && !mb.__bbPatchedAll) {
          if (typeof mb.setSiteState === 'function') {
            const origSetSiteState = mb.setSiteState.bind(mb);
            mb.setSiteState = function (phaseKey) {
              if (state.source === 'blender') {
                mb.siteState = phaseKey;
                setProceduralVisible(false);
                state.constructionVisible = true;
                if (phaseKey === 'shoring') {
                  state.craneVisible = true;
                  state.carVisible = false;
                } else {
                  state.craneVisible = true;
                  state.carVisible = true;
                }
                applyConstructionVisibility();
                return;
              }
              return origSetSiteState(phaseKey);
            };
          }

          if (typeof mb.setCarportVehiclesVisible === 'function') {
            const origSetCars = mb.setCarportVehiclesVisible.bind(mb);
            mb.setCarportVehiclesVisible = function (visible) {
              if (state.source === 'blender') {
                mb.carportVehiclesReconciled = !!visible;
                state.carVisible = !!visible;
                // Keep procedural cars permanently hidden while GLB is active
                if (mb.carportCarMesh) mb.carportCarMesh.visible = false;
                if (mb.carportCarsGroup) mb.carportCarsGroup.visible = false;
                if (mb.siteTruck) mb.siteTruck.visible = false;
                applyConstructionVisibility();
                return;
              }
              return origSetCars(visible);
            };
          }

          if (typeof mb.setCraneAngle === 'function') {
            const origCraneAngle = mb.setCraneAngle.bind(mb);
            mb.setCraneAngle = function (deg) {
              if (state.source === 'blender' && state.craneSlewNode) {
                setGLBCraneSlew(Number(deg) || 0, 0);
                return;
              }
              return origCraneAngle(deg);
            };
          }

          if (typeof mb.setCraneTrolley === 'function') {
            const origCraneTrolley = mb.setCraneTrolley.bind(mb);
            mb.setCraneTrolley = function (ratio) {
              if (state.source === 'blender' && state.craneTrolleyNode) {
                setGLBCraneTrolley(Number(ratio));
                return;
              }
              return origCraneTrolley(ratio);
            };
          }

          if (typeof mb.toggleCADEdges === 'function') {
            const origToggleEdges = mb.toggleCADEdges.bind(mb);
            mb.toggleCADEdges = function (enable) {
              if (state.source === 'blender') {
                // Keep procedural CAD wireframe lines permanently hidden over the Blender GLB
                if (mb.groups && mb.groups.edges) mb.groups.edges.visible = false;
                return;
              }
              return origToggleEdges(enable);
            };
          }

          if (typeof mb.setSectionCut === 'function') {
            const origSetSectionCut = mb.setSectionCut.bind(mb);
            mb.setSectionCut = function (cutConfig) {
              if (state.source === 'blender' && cutConfig) {
                const patched = { ...cutConfig };
                // When sliders are at "Full" default, lift clip planes so full villa & 20m crane stay unclipped
                if (patched.y !== undefined && patched.y >= 11.8) patched.y = 45.0;
                if (patched.x !== undefined && patched.x >= 15.8) patched.x = 45.0;
                return origSetSectionCut(patched);
              }
              return origSetSectionCut(cutConfig);
            };
          }

          if (typeof mb.isolateFloor === 'function') {
            const origIsolate = mb.isolateFloor.bind(mb);
            mb.isolateFloor = function (floorName) {
              if (state.source === 'blender') {
                applyFloorIsolation(floorName);
                return;
              }
              return origIsolate(floorName);
            };
          }

          if (typeof mb.setExplodeBIM === 'function') {
            const origExplode = mb.setExplodeBIM.bind(mb);
            mb.setExplodeBIM = function (enable) {
              if (state.source === 'blender') {
                const targetF = enable ? 1.0 : 0.0;
                if (typeof TWEEN !== 'undefined') {
                  new TWEEN.Tween({ f: state.explodeFactor })
                    .to({ f: targetF }, 900)
                    .easing(TWEEN.Easing.Cubic.Out)
                    .onUpdate((o) => applyExplodeFactor(o.f))
                    .start();
                } else {
                  applyExplodeFactor(targetF);
                }
                return;
              }
              return origExplode(enable);
            };
          }

          mb.__bbPatchedAll = true;
        }

        // Wrap window.toggleSceneObject so Vision AI polling updates the GLB objects instead of procedural meshes
        if (typeof window.toggleSceneObject === 'function' && !window.toggleSceneObject.__bbWrapped) {
          const origToggle = window.toggleSceneObject;
          const wrappedToggle = function (meshName, visible) {
            if (state.source === 'blender') {
              if (meshName === 'carport-car-mesh' || meshName === 'carport-luxury-cars') {
                state.carVisible = !!visible;
                applyConstructionVisibility();
              } else if (meshName === 'worker-group-mesh') {
                // Workers stay controlled manually from /portal (do not auto-show from background photo poll)
              } else if (meshName === 'crane-tower-mesh') {
                state.craneVisible = !!visible;
                applyConstructionVisibility();
              }
            }
            const res = origToggle(meshName, visible);
            if (state.source === 'blender') {
              setProceduralVisible(false);
            }
            return res;
          };
          wrappedToggle.__bbWrapped = true;
          window.toggleSceneObject = wrappedToggle;
        }

        // Listen to BroadcastChannel('jumeirah_twin_sync') so /portal Vision AI updates drive the GLB live
        if (typeof BroadcastChannel !== 'undefined') {
          const ch = new BroadcastChannel('jumeirah_twin_sync');
          ch.addEventListener('message', (ev) => handleSyncMessage(ev && ev.data));
        }

        // Also listen to window postMessage for embedded /portal iframe sync
        window.addEventListener('message', (ev) => handleSyncMessage(ev && ev.data));

        window.BlenderTwinBridge = {
          setModelSource,
          syncVisionState,
          applyFloorIsolation,
          applyExplodeFactor,
          animateGLBCar,
          setGLBCraneSlew,
          setGLBCraneTrolley,
          state
        };

        // Activate Blender GLB model immediately
        setModelSource('blender');
      } else if (tries > 120) {
        clearInterval(timer);
      }
    }, 100);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
