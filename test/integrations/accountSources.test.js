import { AVAILABLE_INTEGRATIONS } from '../../src/integrations';
import { BANKS } from './recordedSyncs/banks';

describe('every institution', () => {
  it('has a source, so its accounts go to every sink', () => {
    expect(AVAILABLE_INTEGRATIONS.length).toBeGreaterThanOrEqual(10);
    expect(AVAILABLE_INTEGRATIONS.filter(({ source }) => !source).map(({ manifest }) => manifest.id)).toEqual([]);
  });

  it('has a record of what its syncs send', () => {
    const recorded = new Set(Object.values(BANKS).map(({ id }) => id));
    expect(AVAILABLE_INTEGRATIONS.map(({ manifest }) => manifest.id).filter((id) => !recorded.has(id))).toEqual([]);
  });
});
