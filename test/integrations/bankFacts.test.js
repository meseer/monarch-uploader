import { AVAILABLE_INTEGRATIONS } from '../../src/integrations';

describe('every institution', () => {
  it('has what Fistful needs, or leaves it out on purpose', () => {
    const without = AVAILABLE_INTEGRATIONS.filter(
      ({ syncHooks, source }) => !source && syncHooks.bankFacts === undefined,
    );
    expect(without.map(({ manifest }) => manifest.id)).toEqual([]);
    expect(AVAILABLE_INTEGRATIONS.length).toBeGreaterThanOrEqual(10);
  });
});
