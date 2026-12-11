/**
 * VILLA 003 — DYNAMIC PEOPLE SYSTEM & SCALE DEMO (10 -> 1000)
 * Additive module for Jumeirah Islands Digital Twin.
 *
 * Automatically switches between:
 *  - 'individual' mode (< PPL_SCALE.threshold): individual articulated figures with PPE rings,
 *    smooth fade-in/out, and walking/turning animation.
 *  - 'instanced' mode (>= PPL_SCALE.threshold): single THREE.InstancedMesh draw call
 *    supporting up to PPL_SCALE.maxInstanced (2000) figures with smooth lerp & PPE colors.
 */
(function () {
  'use strict';

  const PPL_SCALE = {
    threshold: 80,       // at or above this count, switch to instanced rendering
    maxInstanced: 2000,  // hard cap for the instanced pool
  };

  const PPL = {
    root: null,
    pool: new Map(),     // id -> individual entry { id, group, mats, targetX, targetZ, currentX, currentZ, opacity, removing, walkPhase }
    mode: 'individual',  // 'individual' | 'instanced'
    instanced: null,     // { mesh, ids, targets, current, freeList }
    individualRafStarted: false,
    instancedRafStarted: false,
    lastTickTime: performance.now(),
  };

  function ppl_ensureRoot() {
    if (PPL.root) return PPL.root;
    if (!window.scene || typeof THREE === 'undefined') return null;

    let existing = window.scene.getObjectByName('ppl_root');
    if (!existing) {
      existing = new THREE.Group();
      existing.name = 'ppl_root';
      window.scene.add(existing);
    }
    PPL.root = existing;
    return PPL.root;
  }

  function ppl_createIndividualEntry(p) {
    const group = new THREE.Group();
    const helmetOn = !p.ppe || p.ppe.helmet !== false;
    const vestOn = !p.ppe || p.ppe.vest !== false;
    const compliant = helmetOn && vestOn;

    const mats = [];
    const makeMat = (color, opts = {}) => {
      const m = new THREE.MeshStandardMaterial({
        color,
        roughness: opts.roughness !== undefined ? opts.roughness : 0.65,
        transparent: true,
        opacity: 0,
        side: opts.side || THREE.FrontSide,
      });
      mats.push(m);
      return m;
    };

    const pantsMat = makeMat(0x1e293b, { roughness: 0.8 });
    const vestMat = makeMat(vestOn ? 0xff6b00 : 0x64748b, { roughness: 0.5 });
    const skinMat = makeMat(0xd4a373, { roughness: 0.7 });
    const helmetMat = makeMat(0xffd000, { roughness: 0.3 });
    const ringMat = makeMat(compliant ? 0x00e676 : 0xff4d6d, {
      roughness: 0.2,
      side: THREE.DoubleSide,
    });

    // Left & right legs (pivoted at hip for subtle walk cycle)
    const legGeo = new THREE.BoxGeometry(0.13, 0.78, 0.16);
    const leftLeg = new THREE.Mesh(legGeo, pantsMat);
    leftLeg.position.set(-0.09, 0.39, 0);
    group.add(leftLeg);

    const rightLeg = new THREE.Mesh(legGeo, pantsMat);
    rightLeg.position.set(0.09, 0.39, 0);
    group.add(rightLeg);

    // Torso / safety vest
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.58, 0.22), vestMat);
    torso.position.y = 1.07;
    group.add(torso);

    // Head
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 10), skinMat);
    head.position.y = 1.5;
    group.add(head);

    // Hard hat (visible when helmetOn)
    if (helmetOn) {
      const hat = new THREE.Mesh(
        new THREE.SphereGeometry(0.15, 10, 8, 0, Math.PI * 2, 0, Math.PI / 2),
        helmetMat
      );
      hat.position.y = 1.54;
      group.add(hat);

      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.025, 12), helmetMat);
      brim.position.y = 1.54;
      group.add(brim);
    }

    // PPE status ground ring
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.46, 20), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.03;
    group.add(ring);

    const startX = Number(p.x) || 0;
    const startZ = Number(p.z) || 0;
    group.position.set(startX, 0, startZ);

    return {
      id: String(p.id),
      group,
      leftLeg,
      rightLeg,
      torso,
      ring,
      ringMat,
      vestMat,
      mats,
      compliant,
      helmetOn,
      vestOn,
      currentX: startX,
      currentZ: startZ,
      targetX: startX,
      targetZ: startZ,
      opacity: 0,
      removing: false,
      walkPhase: Math.random() * Math.PI * 2,
    };
  }

  function ppl_disposeEntry(entry) {
    if (!entry || !entry.group) return;
    if (PPL.root) PPL.root.remove(entry.group);
    entry.group.traverse((c) => {
      if (c.geometry) c.geometry.dispose();
      if (c.material) {
        if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
        else c.material.dispose();
      }
    });
  }

  function ppl_syncIndividual(people) {
    const root = ppl_ensureRoot();
    if (!root) return;

    const list = Array.isArray(people) ? people : [];
    const seen = new Set();

    list.forEach((p) => {
      if (!p || p.id === undefined || p.id === null) return;
      const id = String(p.id);
      seen.add(id);

      const tx = Number(p.x) || 0;
      const tz = Number(p.z) || 0;
      const helmetOn = !p.ppe || p.ppe.helmet !== false;
      const vestOn = !p.ppe || p.ppe.vest !== false;
      const compliant = helmetOn && vestOn;

      let entry = PPL.pool.get(id);
      if (!entry) {
        entry = ppl_createIndividualEntry(p);
        PPL.pool.set(id, entry);
        root.add(entry.group);
      } else {
        entry.removing = false;
        entry.targetX = tx;
        entry.targetZ = tz;
        if (entry.compliant !== compliant) {
          entry.compliant = compliant;
          entry.ringMat.color.setHex(compliant ? 0x00e676 : 0xff4d6d);
        }
        if (entry.vestOn !== vestOn) {
          entry.vestOn = vestOn;
          entry.vestMat.color.setHex(vestOn ? 0xff6b00 : 0x64748b);
        }
      }
    });

    // Fade out entries no longer present in latest snapshot
    PPL.pool.forEach((entry) => {
      if (!seen.has(entry.id)) {
        entry.removing = true;
      }
    });

    if (!PPL.individualRafStarted) {
      PPL.individualRafStarted = true;
      PPL.lastTickTime = performance.now();
      requestAnimationFrame(ppl_individualTick);
    }
  }

  function ppl_individualTick(now) {
    const dt = Math.min((now - (PPL.lastTickTime || now)) / 1000, 0.1);
    PPL.lastTickTime = now;

    if (PPL.mode === 'individual' && PPL.pool.size > 0) {
      const toDelete = [];
      PPL.pool.forEach((entry, id) => {
        // Fade in / out
        if (entry.removing) {
          entry.opacity = Math.max(0, entry.opacity - dt * 2.5);
          if (entry.opacity <= 0.01) {
            toDelete.push(id);
            return;
          }
        } else if (entry.opacity < 1) {
          entry.opacity = Math.min(1, entry.opacity + dt * 2.5);
        }

        for (let i = 0; i < entry.mats.length; i++) {
          entry.mats[i].opacity = entry.opacity;
        }

        // Smooth walk and turn toward target
        const dx = entry.targetX - entry.currentX;
        const dz = entry.targetZ - entry.currentZ;
        const dist = Math.hypot(dx, dz);

        if (dist > 0.02) {
          const stepFactor = Math.min(1, dt * 3.5);
          entry.currentX += dx * stepFactor;
          entry.currentZ += dz * stepFactor;
          entry.group.position.x = entry.currentX;
          entry.group.position.z = entry.currentZ;

          const desiredRot = Math.atan2(dx, dz);
          let diff = desiredRot - entry.group.rotation.y;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          entry.group.rotation.y += diff * Math.min(1, dt * 8);

          entry.walkPhase += dt * 11;
          const swing = Math.sin(entry.walkPhase) * 0.35;
          entry.leftLeg.rotation.x = swing;
          entry.rightLeg.rotation.x = -swing;
          entry.torso.position.y = 1.07 + Math.abs(Math.sin(entry.walkPhase)) * 0.04;
        } else {
          entry.leftLeg.rotation.x *= 0.85;
          entry.rightLeg.rotation.x *= 0.85;
          entry.torso.position.y = 1.07;
        }
      });

      for (let i = 0; i < toDelete.length; i++) {
        const id = toDelete[i];
        const entry = PPL.pool.get(id);
        ppl_disposeEntry(entry);
        PPL.pool.delete(id);
      }
    }

    requestAnimationFrame(ppl_individualTick);
  }

  function ppl_buildInstancedPool() {
    const root = ppl_ensureRoot();
    if (!root) return;

    // Simple capsule/cylinder per person — kept minimal since detail is invisible at scale
    const geo = new THREE.CylinderGeometry(0.25, 0.25, 1.7, 6);
    // Do NOT set vertexColors: true on CylinderGeometry (no vertex color attribute in r128);
    // InstancedMesh automatically binds mesh.instanceColor when setColorAt is used.
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 });

    const mesh = new THREE.InstancedMesh(geo, mat, PPL_SCALE.maxInstanced);
    mesh.name = 'ppl_instanced';
    mesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(PPL_SCALE.maxInstanced * 3),
      3
    );
    mesh.count = 0; // nothing drawn until synced
    mesh.frustumCulled = false;
    root.add(mesh);

    PPL.instanced = {
      mesh,
      ids: new Map(),                                        // id -> instance index
      targets: new Float32Array(PPL_SCALE.maxInstanced * 2), // target x,z per instance
      current: new Float32Array(PPL_SCALE.maxInstanced * 2), // current x,z per instance
      freeList: [],
    };

    if (!PPL.instancedRafStarted) {
      PPL.instancedRafStarted = true;
      requestAnimationFrame(ppl_instancedTick);
    }
  }

  function ppl_syncInstanced(people) {
    const inst = PPL.instanced;
    if (!inst) return;

    const list = (Array.isArray(people) ? people : []).slice(0, PPL_SCALE.maxInstanced);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    // Preserve current positions for existing IDs when count/IDs change
    const prevCurrent = new Float32Array(list.length * 2);
    const nextIds = new Map();

    list.forEach((p, idx) => {
      const id = String(p.id);
      const px = Number(p.x) || 0;
      const pz = Number(p.z) || 0;
      const oldIdx = inst.ids.get(id);

      nextIds.set(id, idx);
      if (oldIdx !== undefined) {
        prevCurrent[idx * 2] = inst.current[oldIdx * 2];
        prevCurrent[idx * 2 + 1] = inst.current[oldIdx * 2 + 1];
      } else {
        // Spawn directly at position (no fade/walk at this scale)
        prevCurrent[idx * 2] = px;
        prevCurrent[idx * 2 + 1] = pz;
      }

      inst.targets[idx * 2] = px;
      inst.targets[idx * 2 + 1] = pz;

      const helmetOn = !p.ppe || p.ppe.helmet !== false;
      const vestOn = !p.ppe || p.ppe.vest !== false;
      color.set(helmetOn && vestOn ? 0x00e676 : 0xff4d6d);
      inst.mesh.setColorAt(idx, color);

      dummy.position.set(prevCurrent[idx * 2], 0.85, prevCurrent[idx * 2 + 1]);
      dummy.updateMatrix();
      inst.mesh.setMatrixAt(idx, dummy.matrix);
    });

    for (let i = 0; i < prevCurrent.length; i++) {
      inst.current[i] = prevCurrent[i];
    }
    inst.ids = nextIds;
    inst.mesh.count = list.length;
    inst.mesh.instanceMatrix.needsUpdate = true;
    if (inst.mesh.instanceColor) {
      inst.mesh.instanceColor.needsUpdate = true;
    }
  }

  function ppl_instancedTick() {
    const inst = PPL.instanced;
    if (inst && PPL.mode === 'instanced' && inst.mesh.count > 0) {
      const dummy = new THREE.Object3D();
      const speed = 0.03; // simple lerp factor — smooths movement without full walk animation at this scale
      for (let i = 0; i < inst.mesh.count; i++) {
        inst.current[i * 2] += (inst.targets[i * 2] - inst.current[i * 2]) * speed;
        inst.current[i * 2 + 1] += (inst.targets[i * 2 + 1] - inst.current[i * 2 + 1]) * speed;
        dummy.position.set(inst.current[i * 2], 0.85, inst.current[i * 2 + 1]);
        dummy.updateMatrix();
        inst.mesh.setMatrixAt(i, dummy.matrix);
      }
      inst.mesh.instanceMatrix.needsUpdate = true;
    }
    requestAnimationFrame(ppl_instancedTick);
  }

  function ppl_switchMode(newMode) {
    console.log(`[PPL] Switching render mode: ${PPL.mode} -> ${newMode}`);

    if (PPL.mode === 'individual') {
      // Tear down all individual meshes before switching to instanced
      PPL.pool.forEach((en) => {
        ppl_disposeEntry(en);
      });
      PPL.pool.clear();
    }

    if (newMode === 'instanced' && !PPL.instanced) {
      ppl_buildInstancedPool();
    }

    if (newMode === 'individual' && PPL.instanced) {
      PPL.instanced.mesh.visible = false; // keep built, just hide — cheap to reuse if count fluctuates
      PPL.instanced.mesh.count = 0;
      PPL.instanced.ids.clear();
    }

    if (newMode === 'instanced' && PPL.instanced) {
      PPL.instanced.mesh.visible = true;
    }

    PPL.mode = newMode;
  }

  function ppl_sync(people) {
    const list = Array.isArray(people) ? people : [];
    const count = list.length;
    const wantMode = count >= PPL_SCALE.threshold ? 'instanced' : 'individual';

    if (wantMode !== PPL.mode) {
      ppl_switchMode(wantMode);
    }

    if (PPL.mode === 'instanced') {
      ppl_syncInstanced(list);
    } else {
      ppl_syncIndividual(list);
    }
  }

  // Expose globals for app.js & console debugging
  window.PPL_SCALE = PPL_SCALE;
  window.PPL = PPL;
  window.ppl_sync = ppl_sync;
  window.ppl_switchMode = ppl_switchMode;
  window.ppl_syncIndividual = ppl_syncIndividual;
  window.ppl_syncInstanced = ppl_syncInstanced;
  window.ppl_buildInstancedPool = ppl_buildInstancedPool;
})();
