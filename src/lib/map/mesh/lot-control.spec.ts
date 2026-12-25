import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as codec from '$lib/data/ground-codec';
import type { ParcelId } from '$lib/data/parcel';
import { SLOT, timelineSmall } from '../fixtures/timeline-small';
import { createMapGround } from '../ground/map-ground';
import { standOfModel } from '../ground/stand';
import { hillGrid, offset } from '../test/hill-grid';
import { LotDays } from './lot-days';
import { ProjectRowStore, ROW_FLAG } from './project-rows';
import { MODEL_STRUCTURE_BIT, SimBuildings } from './sim-buildings';
import { createLotRuntime, type LotRuntime, type ModelId } from './lot-control';
import { INSTANCE_BYTES, MODEL_REF_TILE, placeInstance } from './models';
import { syntheticModel } from './test/synthetic-model';

/** The centre of the ref tile, so placements land at 4096,4096. */
const CENTRE: [number, number] = (() => {
  const n = 2 ** MODEL_REF_TILE.z;
  const lng = ((MODEL_REF_TILE.x + 0.5) / n) * 360 - 180;
  const my = (MODEL_REF_TILE.y + 0.5) / n;
  return [lng, (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI];
})();

function instanceLots(rt: LotRuntime, model: ModelId): number[] {
  const { data, count } = rt.models.instances(model);
  const view = new DataView(data);
  return Array.from({ length: count }, (_, i) => view.getUint32(i * INSTANCE_BYTES + 24, true));
}

describe('createLotRuntime', () => {
  let rt: LotRuntime;
  let M: ModelId;
  beforeEach(() => {
    rt = createLotRuntime();
    M = rt.control.registerModel(syntheticModel(100));
  });

  it('whenSeen holds an anchored model until a tile carries its lot', () => {
    rt.control.city.assignModel('a', M, { anchor: CENTRE, whenSeen: true });
    expect(rt.models.instances(M).count).toBe(0);
    rt.noteCentre('a', [0, 0]);
    expect(rt.models.instances(M).count).toBe(1);
    const [u, v] = new Float32Array(rt.models.instances(M).data, 0, 2);
    expect([Math.round(u), Math.round(v)]).toEqual([4096, 4096]);
  });

  it('assignModel hides the box and draws the model', () => {
    rt.noteCentre('a', CENTRE);
    rt.control.city.assignModel('a', M);
    expect(rt.control.composed('a')).toMatchObject({
      view: 'hidden',
      model: M,
      modelHidden: false
    });
    expect(rt.models.instances(M).count).toBe(1);
    expect(instanceLots(rt, M)).toEqual([rt.registry.indexOf('a')]);
    const f = new Float32Array(rt.models.instances(M).data, 0, 2);
    expect(f[0]).toBeCloseTo(4096, 1);
    expect(f[1]).toBeCloseTo(4096, 1);
  });

  it('the composed texel follows: R hidden, A shown', () => {
    rt.noteCentre('a', CENTRE);
    rt.control.city.assignModel('a', M);
    const i = rt.registry.indexOf('a');
    expect(Array.from(rt.store.texels.subarray(i * 4, i * 4 + 4))).toEqual([2, 255, 0, 0]);
  });

  it('a placement waits for the lot centre, then is placed', () => {
    rt.control.city.assignModel('b', M);
    expect(rt.models.instances(M).count).toBe(0);
    expect(rt.control.composed('b').model).toBe(M);
    expect(rt.centreOf('b')).toBeNull();
    rt.noteCentre('b', CENTRE);
    expect(rt.centreOf('b')).toEqual(CENTRE);
    expect(rt.models.instances(M).count).toBe(1);
  });

  it('the first-seen centre stays', () => {
    rt.noteCentre('b', CENTRE);
    rt.noteCentre('b', [0, 0]);
    expect(rt.centreOf('b')).toEqual(CENTRE);
  });

  it('a placement anchor needs no centre', () => {
    rt.control.city.assignModel('c', M, { anchor: CENTRE, bearingDeg: 45 });
    expect(rt.models.instances(M).count).toBe(1);
    const f = new Float32Array(rt.models.instances(M).data, 0, 4);
    expect(f[2]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(f[3]).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('reassigning moves the lot to the new model', () => {
    const N = rt.control.registerModel(syntheticModel(100));
    rt.noteCentre('a', CENTRE);
    rt.control.city.assignModel('a', M);
    rt.control.city.assignModel('a', N);
    expect(rt.models.instances(M).count).toBe(0);
    expect(rt.models.instances(N).count).toBe(1);
    expect(rt.control.city.modelOf('a')).toBe(N);
  });

  it('a pending reassignment drops the placed instance of the old model', () => {
    const N = rt.control.registerModel(syntheticModel(100));
    rt.control.city.assignModel('a', M, { anchor: CENTRE });
    rt.control.city.assignModel('a', N);
    expect(rt.models.instances(M).count).toBe(0);
    expect(rt.models.instances(N).count).toBe(0);
    rt.noteCentre('a', CENTRE);
    expect(rt.models.instances(N).count).toBe(1);
  });

  it('assigning an unregistered model throws', () => {
    expect(() => rt.control.city.assignModel('a', 'model-999' as ModelId)).toThrow(/model-999/);
    expect(rt.control.city.modelOf('a')).toBeNull();
  });

  it('removeModel restores the box: the city view returns to unset', () => {
    rt.noteCentre('a', CENTRE);
    rt.control.city.set('a', { view: 'cleared' });
    rt.control.city.assignModel('a', M);
    rt.control.city.removeModel('a');
    expect(rt.control.composed('a')).toMatchObject({ view: 'standing', model: null });
    expect(rt.models.instances(M).count).toBe(0);
  });

  it('removeModel clears the city modelHidden; a sim view still wins', () => {
    rt.noteCentre('a', CENTRE);
    rt.control.city.assignModel('a', M);
    rt.control.city.setModelHidden('a', true);
    rt.control.city.removeModel('a');
    expect(rt.control.city.get('a')).toEqual({});
    expect(rt.control.composed('a').modelHidden).toBe(false);

    rt.control.city.assignModel('a', M);
    rt.control.sim.set('a', { view: 'cleared' });
    expect(rt.control.composed('a')).toMatchObject({ view: 'cleared', modelHidden: true });
  });

  it('removeModel on a lot with no model leaves the city view', () => {
    rt.control.city.set('a', { view: 'cleared' });
    rt.control.city.removeModel('a');
    expect(rt.control.city.get('a')).toEqual({ view: 'cleared' });
  });

  it('removeModel cancels a waiting placement', () => {
    rt.control.city.assignModel('b', M);
    rt.control.city.removeModel('b');
    rt.noteCentre('b', CENTRE);
    expect(rt.models.instances(M).count).toBe(0);
  });

  it('a simulation view hides the city model; sim.resetAll brings it back', () => {
    rt.noteCentre('a', CENTRE);
    rt.control.city.assignModel('a', M);
    rt.control.sim.set('a', { view: 'cleared' });
    expect(rt.control.composed('a').modelHidden).toBe(true);
    expect(rt.control.composed('a').view).toBe('cleared');
    rt.control.sim.resetAll();
    expect(rt.control.composed('a')).toMatchObject({
      view: 'hidden',
      model: M,
      modelHidden: false
    });
    expect(rt.models.instances(M).count).toBe(1);
  });

  it('city reset drops the lot from its model', () => {
    rt.noteCentre('a', CENTRE);
    rt.noteCentre('b', CENTRE);
    rt.control.city.assignModel('a', M);
    rt.control.city.assignModel('b', M);
    rt.control.city.reset('a');
    expect(rt.control.city.modelOf('a')).toBeNull();
    expect(instanceLots(rt, M)).toEqual([rt.registry.indexOf('b')]);
  });

  it('city reset cancels a waiting placement', () => {
    rt.control.city.assignModel('b', M);
    rt.control.city.reset('b');
    rt.noteCentre('b', CENTRE);
    expect(rt.models.instances(M).count).toBe(0);
  });

  it('city resetAll drops the lots it clears from their models, and only those', () => {
    rt.noteCentre('a', CENTRE);
    rt.noteCentre('b', CENTRE);
    rt.control.city.assignModel('a', M);
    rt.control.city.assignModel('b', M);
    rt.control.city.set('b', { tint: 'highlight' });
    rt.control.city.assignModel('w', M); // waiting for its centre
    rt.control.city.resetAll((s) => s.tint === 'highlight');
    expect(rt.control.city.modelOf('b')).toBeNull();
    expect(instanceLots(rt, M)).toEqual([rt.registry.indexOf('a')]);

    rt.control.city.resetAll();
    expect(rt.models.instances(M).count).toBe(0);
    expect(rt.control.city.modelOf('a')).toBeNull();
    rt.noteCentre('w', CENTRE);
    expect(rt.models.instances(M).count).toBe(0);
  });

  it('unregisterModel removes it from every lot and restores their boxes', () => {
    const N = rt.control.registerModel(syntheticModel(100));
    rt.noteCentre('a', CENTRE);
    rt.noteCentre('b', CENTRE);
    rt.noteCentre('c', CENTRE);
    rt.control.city.assignModel('a', M);
    rt.control.city.assignModel('b', M);
    rt.control.city.setModelHidden('b', true);
    rt.control.city.assignModel('c', N);
    rt.control.city.assignModel('w', M); // waiting
    rt.control.unregisterModel(M);
    for (const id of ['a', 'b', 'w']) {
      expect(rt.control.composed(id)).toEqual({
        view: 'standing',
        tint: null,
        clipM: null,
        model: null,
        modelHidden: false,
        simView: false
      });
    }
    expect(rt.models.instances(M).count).toBe(0);
    expect(rt.models.mesh(M)).toBeUndefined();
    expect(rt.control.city.modelOf('c')).toBe(N);
    expect(rt.models.instances(N).count).toBe(1);
    rt.noteCentre('w', CENTRE);
    expect(rt.models.instances(N).count).toBe(1);
  });

  it('unregisterModel leaves lots alone when a structure uses the model', () => {
    rt.control.city.assignModel('b', M, { anchor: CENTRE });
    rt.control.city.set('a', { view: 'cleared' });
    const lots = rt.registry.size;
    const cleared = vi.spyOn(rt.store, 'setCityModel');
    const stand = { baseM: 60, footM: 60 };
    rt.models.put(M, 's:test-bridge', placeInstance(CENTRE, {}, MODEL_STRUCTURE_BIT, stand));
    expect(instanceLots(rt, M)).toEqual([rt.registry.indexOf('b'), MODEL_STRUCTURE_BIT]);
    rt.control.unregisterModel(M);
    expect(rt.models.instances(M).count).toBe(0);
    // the structure is no lot, and has no texel
    expect(cleared.mock.calls).toEqual([['b', null]]);
    expect(rt.registry.peek('s:test-bridge')).toBeUndefined();
    expect(rt.registry.size).toBe(lots);
    expect(rt.control.composed('a').view).toBe('cleared');
    expect(rt.control.composed('b')).toMatchObject({ view: 'standing', model: null });
  });

  it('setModelHidden and modelOf', () => {
    expect(rt.control.city.modelOf('a')).toBeNull();
    rt.noteCentre('a', CENTRE);
    rt.control.city.assignModel('a', M);
    expect(rt.control.city.modelOf('a')).toBe(M);
    rt.control.city.setModelHidden('a', true);
    expect(rt.control.composed('a')).toMatchObject({ model: M, modelHidden: true });
    const i = rt.registry.indexOf('a');
    expect(rt.store.texels[i * 4 + 3]).toBe(1);
    rt.control.city.setModelHidden('a', false);
    expect(rt.control.composed('a').modelHidden).toBe(false);
    rt.control.city.removeModel('a');
    expect(rt.control.city.modelOf('a')).toBeNull();
  });

  it('sim writes never touch the city layer', () => {
    rt.noteCentre('a', CENTRE);
    rt.control.city.set('a', { tint: 'highlight', clipM: 20 });
    rt.control.city.assignModel('a', M);
    const before = { ...rt.control.city.get('a') };
    rt.control.sim.set('a', { view: 'cleared', tint: null, clipM: 4 });
    rt.control.sim.setMany(['a', 'b'], { view: 'hidden' });
    expect(rt.control.city.get('a')).toEqual(before);
    expect(rt.control.composed('a')).toMatchObject({ view: 'hidden', tint: null, clipM: 4 });
    rt.control.sim.reset('a');
    expect(rt.control.city.get('a')).toEqual(before);
    rt.control.sim.resetAll();
    expect(rt.control.city.get('a')).toEqual(before);
    expect(rt.control.sim.get('a')).toEqual({});
    expect(rt.models.instances(M).count).toBe(1);
  });

  it('sim resetAll with a filter clears only the matching lots', () => {
    rt.control.sim.setMany(['a', 'b'], { view: 'cleared' });
    rt.control.sim.set('b', { tint: 'highlight' });
    rt.control.sim.resetAll((s) => s.tint === 'highlight');
    expect(rt.control.sim.get('a')).toEqual({ view: 'cleared' });
    expect(rt.control.sim.get('b')).toEqual({});
  });

  it('city setMany writes the city layer', () => {
    rt.control.city.setMany(['a', 'b'], { clipM: 10 });
    expect(rt.control.composed('b').clipM).toBe(10);
    expect(rt.control.sim.get('b')).toEqual({});
  });

  it('createLotRuntime makes one row store, one lot days and one SimBuildings on its registry', () => {
    expect(rt.rows).toBeInstanceOf(ProjectRowStore);
    expect(rt.lotDays).toBeInstanceOf(LotDays);
    expect(rt.simBuildings).toBeInstanceOf(SimBuildings);
    expect(rt.simBuildings.lotDays).toBe(rt.lotDays);
    expect(rt.rows).toBe(rt.rows);
    // The lot days index lots through the runtime's registry.
    rt.lotDays.replace([{ parcelId: 'z' as ParcelId, day: 0 }]);
    rt.lotDays.commit(['z' as ParcelId]);
    expect(rt.registry.peek('z')).toBeDefined();
    // The sim's rows are the runtime's.
    rt.simBuildings.setTimelineCell(structuredClone(timelineSmall.cells[0]), null);
    expect(rt.rows.rowOf(SLOT.a.projectId)).toBeGreaterThan(0);
  });

  it('createLotRuntime gives SimBuildings opts.now, else performance.now', () => {
    expect(createLotRuntime({ now: () => 7 }).simBuildings.nowMs()).toBe(7);
    const spy = vi.spyOn(performance, 'now').mockReturnValue(99);
    expect(rt.simBuildings.nowMs()).toBe(99);
    spy.mockRestore();
  });

  it('noteCentre forwards to simBuildings: a waiting project model is placed', () => {
    const cell = structuredClone(timelineSmall.cells[0]);
    const sa = cell.slotProjectIds.indexOf(SLOT.a.projectId);
    const sc = cell.slotProjectIds.indexOf(SLOT.c.projectId);
    for (let k = 0; k < cell.partCount; k++) if (cell.partSlot[k] === sa) cell.partSlot[k] = sc;
    rt.simBuildings.setTimelineCell(cell, null);
    rt.simBuildings.assignProjectModel(SLOT.a.projectId, M);
    expect(rt.models.instances(M).count).toBe(0);
    rt.noteCentre(SLOT.a.parcelId, CENTRE);
    expect(rt.models.instances(M).count).toBe(1);
    const f = new Float32Array(rt.models.instances(M).data, 0, 2);
    expect(f[0]).toBeCloseTo(4096, 1);
    expect(f[1]).toBeCloseTo(4096, 1);
  });

  it('unregisterModel drops project and construction instances and clears the flag', () => {
    rt.noteCentre('a', CENTRE);
    rt.control.city.assignModel('a', M);
    rt.simBuildings.setTimelineCell(structuredClone(timelineSmall.cells[0]), null);
    rt.simBuildings.assignProjectModel(SLOT.a.projectId, M);
    rt.simBuildings.setConstructionModel(M);
    expect(rt.models.instances(M).count).toBeGreaterThan(2);
    const size = rt.registry.size;
    rt.control.unregisterModel(M);
    expect(rt.models.instances(M).count).toBe(0);
    expect(rt.control.city.modelOf('a')).toBeNull();
    const row = rt.rows.rowOf(SLOT.a.projectId)!;
    expect(rt.rows.read(row).values.flags & ROW_FLAG.model).toBe(0);
    // The model keys never take lot indices.
    expect(rt.registry.size).toBe(size);
    expect([...Array(size).keys()].some((i) => /^[pc]:/.test(rt.registry.keyOf(i) ?? ''))).toBe(
      false
    );
  });

  describe('on the ground', () => {
    const grid = hillGrid((e) => 100 + e / 4, { at: CENTRE });
    const mesh = syntheticModel(100);
    const standAt = (i: number): number[] => {
      const { data } = rt.models.instances(M);
      return [...new Float32Array(data, i * INSTANCE_BYTES + 28, 2)];
    };
    const standFor = (at: [number, number], bearingDeg = 0) => {
      const s = standOfModel(grid, mesh, at, { bearingDeg });
      return [Math.fround(s.baseM), Math.fround(s.footM)];
    };

    it('stands models placed before the ground came', () => {
      const ground = createMapGround({ terrain: 't', ground: 'g' });
      rt = createLotRuntime({ ground });
      M = rt.control.registerModel(mesh);
      const east = offset(40, 0, CENTRE);
      rt.control.city.assignModel('a', M, { anchor: east, bearingDeg: 90 });
      rt.control.city.assignModel('b', M);
      rt.noteCentre('b', CENTRE);
      rt.control.city.assignModel('gone', M, { anchor: east });
      rt.control.city.removeModel('gone');
      // not drawn at sea level meanwhile
      rt.models.placeShare();
      expect(rt.models.instances(M).count).toBe(0);
      ground.arrive(grid);
      rt.models.placeShare();
      expect(instanceLots(rt, M)).toEqual(['a', 'b'].map((k) => rt.registry.indexOf(k)));
      expect(standAt(0)).toEqual(standFor(east, 90));
      expect(standAt(1)).toEqual(standFor(CENTRE));
    });

    describe('a model that waits for its lot to be seen', () => {
      const anchor = offset(40, 0, CENTRE);
      const placement = { anchor, bearingDeg: 90, whenSeen: true };
      const ground = () => createMapGround({ terrain: 't', ground: 'g' });
      const start = (on: ReturnType<typeof ground>) => {
        rt = createLotRuntime({ ground: on });
        M = rt.control.registerModel(mesh);
        rt.control.city.assignModel('a', M, placement);
      };
      const count = () => rt.models.instances(M).count;

      it('stands on the ground that came before its lot', () => {
        const on = ground();
        on.arrive(grid);
        start(on);
        rt.models.placeShare();
        expect(count()).toBe(0);
        rt.noteCentre('a', CENTRE);
        expect(count()).toBe(1);
        expect(standAt(0)).toEqual(standFor(anchor, 90));
      });

      it('stands on the ground that came after its lot', () => {
        const on = ground();
        start(on);
        rt.noteCentre('a', CENTRE);
        rt.models.placeShare();
        // not drawn at sea level meanwhile
        expect(count()).toBe(0);
        on.arrive(grid);
        rt.models.placeShare();
        expect(count()).toBe(1);
        expect(standAt(0)).toEqual(standFor(anchor, 90));
      });

      it('still waits for its lot when the ground comes or fails', () => {
        const on = ground();
        start(on);
        on.arrive(grid);
        rt.models.placeShare();
        expect(count()).toBe(0);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        on.fail('gone');
        warn.mockRestore();
        rt.models.placeShare();
        expect(count()).toBe(0);
        rt.noteCentre('a', CENTRE);
        expect(standAt(0)).toEqual([0, 0]);
      });

      it('stands at 0 when the ground fails after its lot was seen', () => {
        const on = ground();
        start(on);
        rt.noteCentre('a', CENTRE);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        on.fail('gone');
        warn.mockRestore();
        rt.models.placeShare();
        expect(count()).toBe(1);
        expect(standAt(0)).toEqual([0, 0]);
      });
    });

    it('unregisterModel forgets the lots held for the ground too', () => {
      const ground = createMapGround({ terrain: 't', ground: 'g' });
      rt = createLotRuntime({ ground });
      M = rt.control.registerModel(mesh);
      rt.control.city.assignModel('a', M, { anchor: CENTRE });
      rt.control.unregisterModel(M);
      expect(rt.control.city.modelOf('a')).toBeNull();
      expect(rt.control.composed('a').view).toBe('standing');
    });

    it('a lot change reads no ground and writes no instance', () => {
      const ground = createMapGround({ terrain: 't', ground: 'g' });
      ground.arrive(grid);
      rt = createLotRuntime({ ground });
      M = rt.control.registerModel(mesh);
      rt.control.city.assignModel('a', M, { anchor: CENTRE });
      rt.models.takeDirty();
      const under = vi.spyOn(codec, 'groundUnder');
      rt.control.city.set('a', { clipM: 6, tint: 'highlight' });
      rt.control.city.setModelHidden('a', true);
      rt.models.placeShare();
      expect(under).not.toHaveBeenCalled();
      expect(rt.models.takeDirty()).toEqual([]);
      under.mockRestore();
    });
  });

  describe('change listeners (the layer repaints on them)', () => {
    let stateChanges = 0;
    let modelChanges = 0;
    beforeEach(() => {
      stateChanges = 0;
      modelChanges = 0;
      rt.store.onChange = () => stateChanges++;
      rt.models.onChange = () => modelChanges++;
      rt.noteCentre('a', CENTRE);
    });

    it('re-assigning the same model with a new placement reports a model change', () => {
      rt.control.city.assignModel('a', M, { scale: 1 });
      modelChanges = 0;
      rt.control.city.assignModel('a', M, { scale: 3 });
      expect(modelChanges).toBeGreaterThan(0);
    });

    it('removeModel reports a state and a model change', () => {
      rt.control.city.assignModel('a', M);
      stateChanges = modelChanges = 0;
      rt.control.city.removeModel('a');
      expect(stateChanges).toBeGreaterThan(0);
      expect(modelChanges).toBeGreaterThan(0);
    });

    it('setModelHidden reports a state change', () => {
      rt.control.city.assignModel('a', M);
      stateChanges = 0;
      rt.control.city.setModelHidden('a', true);
      expect(stateChanges).toBeGreaterThan(0);
    });

    it('a sim view reports a state change; a cleared listener is not called', () => {
      rt.control.sim.set('a', { view: 'cleared' });
      expect(stateChanges).toBe(1);
      rt.store.onChange = null;
      rt.models.onChange = null;
      rt.control.sim.reset('a');
      rt.control.city.assignModel('a', M);
      expect(stateChanges).toBe(1);
      expect(modelChanges).toBe(0);
    });
  });
});
