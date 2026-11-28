import { describe, expect, it, vi } from 'vitest';
import { affectsView, classify, Debouncer, planReload } from '../src/scene/reload';

describe('live reload planning', () => {
  it('classifies files', () => {
    expect(classify('/vehicles/etk800/etk800_politi.jbeam')).toBe('jbeam');
    expect(classify('/vehicles/etk800/854_politi_patrol_A.pc')).toBe('pc');
    expect(classify('/vehicles/etk800/politi/skin/skin.materials.json')).toBe('material');
    expect(classify('/vehicles/common/politi/spotlight_test.dae')).toBe('mesh');
    expect(classify('/vehicles/etk800/politi/skin/politi_patrol.PNG')).toBe('texture');
    expect(classify('/vehicles/etk800/info.json')).toBe('other');
  });

  it('plans invalidations per namespace', () => {
    const p = planReload([
      { vpath: '/vehicles/etk800/a.jbeam', type: 'change' },
      { vpath: '/vehicles/common/politi/main.materials.json', type: 'change' },
      { vpath: '/vehicles/common/politi/spotlight.dae', type: 'change' },
      { vpath: '/vehicles/etk800/b.pc', type: 'change' },
      { vpath: '/readme.md', type: 'change' },
    ]);
    expect(p.remount).toBe(false);
    expect([...p.parts]).toEqual(['/vehicles/etk800/']);
    expect([...p.materials]).toEqual(['/vehicles/common/']);
    expect([...p.meshes]).toEqual(['/vehicles/common/']);
    expect([...p.configs]).toEqual(['/vehicles/etk800/b.pc']);
    expect(planReload([{ vpath: '/vehicles/etk800/new.jbeam', type: 'create' }]).remount).toBe(true);
  });

  it('reloads only affected viewers', () => {
    const etk = { model: 'etk800', config: '/vehicles/etk800/854_politi_patrol_A.pc' };
    const viv = { model: 'vivace' };
    const jb = planReload([{ vpath: '/vehicles/etk800/x.jbeam', type: 'change' }]);
    expect(affectsView(jb, etk)).toBe(true);
    expect(affectsView(jb, viv)).toBe(false);
    const common = planReload([{ vpath: '/vehicles/common/politi/x.png', type: 'change' }]);
    expect(affectsView(common, viv)).toBe(true);
    const ownPc = planReload([{ vpath: '/vehicles/ETK800/854_politi_patrol_A.pc', type: 'change' }]);
    expect(affectsView(ownPc, etk)).toBe(true);
    const otherPc = planReload([{ vpath: '/vehicles/etk800/other.pc', type: 'change' }]);
    expect(affectsView(otherPc, etk)).toBe(false);
  });

  it('debounces bursts into one call', () => {
    vi.useFakeTimers();
    const fire = vi.fn();
    const d = new Debouncer<number>(300, fire);
    d.push(1);
    vi.advanceTimersByTime(200);
    d.push(2);
    vi.advanceTimersByTime(299);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledWith([1, 2]);
    vi.useRealTimers();
  });
});
