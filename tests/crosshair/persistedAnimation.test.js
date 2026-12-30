import '../setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PersistedAnimationManager } from '../../src/crosshair/persistedAnimationManager.js';
import { CrosshairConfiguration } from '../../src/autorec/CrosshairConfiguration.js';
import { DEFAULT_AUTOREC_ENTRY } from '../../src/autorec/autorecManager.js';
import { FoundryVTTV13Adapter } from '../../src/adapter/foundry/foundryvtt-v13-adapter.js';
import { FoundryVTTV14Adapter } from '../../src/adapter/foundry/foundryvtt-v14-adapter.js';
import { crosshairAdapter } from '../../src/adapter/foundry/index.js';

crosshairAdapter.initialize();

test('CrosshairConfiguration normalizes persist flag across default, source, overrides, and toJSON', () => {
    assert.equal(DEFAULT_AUTOREC_ENTRY.persist, true);

    const defaultCfg = new CrosshairConfiguration();
    assert.equal(defaultCfg.persist, true);
    assert.equal(defaultCfg.toJSON().persist, true);

    const customCfg = new CrosshairConfiguration({ persist: false });
    assert.equal(customCfg.persist, false);
    assert.equal(customCfg.toJSON().persist, false);

    const overridden = defaultCfg.overrideWith({ enablePlacedStyling: true, persist: false });
    assert.equal(overridden.persist, false);
    assert.equal(overridden.toJSON().persist, false);
});

test('FoundryVTTV13Adapter and FoundryVTTV14Adapter extractPlacedStylingFlags include persist and asset files', () => {
    const v13 = new FoundryVTTV13Adapter();
    const v14 = new FoundryVTTV14Adapter();

    const config = {
        itemName: 'Fireball',
        persist: true,
        circleFile: 'eskie.crosshair.circle.custom',
        coneFile: 'eskie.crosshair.cone.custom',
        rayFile: 'eskie.crosshair.ray.custom',
        rectangleFile: 'eskie.crosshair.rectangle.custom'
    };

    const v13Flags = v13.extractPlacedStylingFlags(config);
    assert.equal(v13Flags.flags.bbc.persist, true);
    assert.equal(v13Flags.flags.bbc.circleFile, 'eskie.crosshair.circle.custom');
    assert.equal(v13Flags.flags.bbc.rectangleFile, 'eskie.crosshair.rectangle.custom');

    const v14Flags = v14.extractPlacedStylingFlags(config);
    assert.equal(v14Flags.flags.bbc.persist, true);
    assert.equal(v14Flags.flags.bbc.coneFile, 'eskie.crosshair.cone.custom');
    assert.equal(v14Flags.flags.bbc.rectangleFile, 'eskie.crosshair.rectangle.custom');
});

test('PersistedAnimationManager creates, updates, and ends persistent Sequencer effects bound to template', async () => {
    let playedEffects = [];
    let endedEffects = [];

    globalThis.Sequence = class MockSequence {
        constructor() {
            this._effect = null;
        }
        effect() {
            const eff = {
                _name: '',
                _file: '',
                _location: null,
                _rotation: 0,
                _anchor: null,
                _size: null,
                _opacity: 1,
                _persist: false,
                name(n) { this._name = n; return this; },
                file(f) { this._file = f; return this; },
                atLocation(loc) { this._location = loc; return this; },
                rotate(r) { this._rotation = r; return this; },
                anchor(a) { this._anchor = a; return this; },
                size(s, opts) { this._size = s; return this; },
                opacity(o) { this._opacity = o; return this; },
                belowTokens() { return this; },
                persist() { this._persist = true; return this; }
            };
            this._effect = eff;
            return eff;
        }
        async play() {
            if (this._effect) playedEffects.push(this._effect);
            return this;
        }
    };

    const origSequencer = globalThis.Sequencer;
    try {
        globalThis.Sequencer = {
            ...origSequencer,
            EffectManager: {
                endEffects(opts) {
                    endedEffects.push(opts);
                }
            }
        };

        const mockDoc = {
            id: 'tmpl-12345',
            x: 500,
            y: 600,
            direction: 45,
            distance: 20,
            t: 'cone',
            flags: {
                bbc: {
                    persist: true,
                    coneFile: 'eskie.crosshair.cone.thin.fantasy_01.white.full'
                }
            }
        };

        // 1. Sync / Play persistent animation (direction 45 -> Sequencer rotation -45)
        await PersistedAnimationManager.syncPersistedAnimation(mockDoc);
        assert.equal(playedEffects.length, 1);
        assert.equal(playedEffects[0]._name, 'bbc-persisted-tmpl-12345');
        assert.equal(playedEffects[0]._persist, true);
        assert.equal(playedEffects[0]._rotation, -45);

        // 2. Update document rotation and sync (direction 90 -> Sequencer rotation -90)
        mockDoc.direction = 90;
        await PersistedAnimationManager.syncPersistedAnimation(mockDoc);
        assert.equal(playedEffects.length, 2);
        assert.equal(playedEffects[1]._rotation, -90);

        // 3. End persistent animation
        await PersistedAnimationManager.endPersistedAnimation(mockDoc);
        assert.ok(endedEffects.some(e => e.name === 'bbc-persisted-tmpl-12345'));
    } finally {
        globalThis.Sequencer = origSequencer;
        PersistedAnimationManager.clearState();
    }
});

test('REGRESSION: PersistedAnimationManager rounds floating-point circle radius epsilon and skips redundant recreation on unrelated template flag updates', async () => {
    PersistedAnimationManager.clearState();
    const playedEffects = [];
    const endedEffects = [];
    const lifecycleEvents = [];

    const origSequence = globalThis.Sequence;
    const origSequencer = globalThis.Sequencer;

    globalThis.Sequence = class MockSequence {
        constructor() { this._effect = null; }
        effect() {
            const eff = {
                _name: '',
                _file: '',
                _location: null,
                _rotation: 0,
                _anchor: null,
                _size: null,
                name(n) { this._name = n; return this; },
                file(f) { this._file = f; return this; },
                atLocation(loc) { this._location = loc; return this; },
                rotate(r) { this._rotation = r; return this; },
                anchor(a) { this._anchor = a; return this; },
                size(s, opts) { this._size = s; return this; },
                opacity() { return this; },
                belowTokens() { return this; },
                persist() { return this; }
            };
            this._effect = eff;
            return eff;
        }
        async play() {
            if (this._effect) {
                lifecycleEvents.push(`play:${this._effect._name}`);
                playedEffects.push(this._effect);
            }
            return this;
        }
    };

    try {
        const liveEffects = [];
        globalThis.Sequencer = {
            ...origSequencer,
            EffectManager: {
                getEffects({ name }) {
                    return liveEffects.filter(e => e.name === name);
                },
                async endEffects(opts) {
                    lifecycleEvents.push(`end:${opts.name}`);
                    endedEffects.push(opts);
                    await Promise.resolve();
                    for (let i = liveEffects.length - 1; i >= 0; i--) {
                        if (liveEffects[i].name === opts.name) liveEffects.splice(i, 1);
                    }
                }
            }
        };

        const v13 = new FoundryVTTV13Adapter();
        const mockDoc = {
            id: 'dbf-tmpl-1',
            x: 1650,
            y: 1625,
            direction: 0,
            distance: 20.000001,
            t: 'circle',
            flags: {
                bbc: {
                    persist: true,
                    circleFile: 'eskie.crosshair.circle.fantasy_01.white'
                }
            },
            update: async () => {}
        };

        // 1. Initial creation resolves 20.000001 -> radius_20ft (not radius_30ft)
        await v13.handleCreateDocument(mockDoc, {}, 'test-user');
        assert.equal(playedEffects.length, 1);
        assert.equal(playedEffects[0]._file, 'eskie.crosshair.circle.fantasy_01.white.no_base.radius_20ft');
        liveEffects.push({ name: playedEffects[0]._name });

        // 2. MidiQOL / dnd5e flag update must NOT tear down or recreate the persisted effect
        await v13.handleUpdateDocument(
            mockDoc,
            { _id: 'dbf-tmpl-1', flags: { 'midi-qol': { itemUuid: 'Item.123' } } },
            {},
            'test-user'
        );
        assert.equal(playedEffects.length, 1, 'Unrelated flag update must not recreate persisted effect');

        // 3. Redundant direct sync with identical visual state must also skip recreation
        await PersistedAnimationManager.syncPersistedAnimation(mockDoc);
        assert.equal(playedEffects.length, 1, 'Identical visual state sync must not recreate persisted effect');

        // 4. Actual position change awaits endEffects before playing the replacement effect
        lifecycleEvents.length = 0;
        mockDoc.x = 1850;
        await v13.handleUpdateDocument(mockDoc, { _id: 'dbf-tmpl-1', x: 1850 }, {}, 'test-user');
        assert.equal(playedEffects.length, 2, 'Position update must recreate persisted effect at new coordinates');
        const endIdx = lifecycleEvents.indexOf('end:bbc-persisted-dbf-tmpl-1');
        const playIdx = lifecycleEvents.indexOf('play:bbc-persisted-dbf-tmpl-1');
        assert.ok(endIdx !== -1 && playIdx !== -1 && endIdx < playIdx, 'endEffects must complete before replacement play');
    } finally {
        globalThis.Sequence = origSequence;
        globalThis.Sequencer = origSequencer;
        PersistedAnimationManager.clearState();
    }
});
