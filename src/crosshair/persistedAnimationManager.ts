import { log } from "../lib/logger.js";
import { adapter } from "../adapter/index.js";
import { resolveCircleAsset, resolveRectangleAsset } from "./assetResolvers.js";
import { nonEmptyString } from "../lib/utils.js";
import { closest } from "../lib/filemanager.js";

/**
 * Manager for creating, updating, and removing persistent Sequencer effects
 * attached to placed MeasuredTemplate and Region documents on the canvas.
 */
export class PersistedAnimationManager {
    private static _activeStates = new Map<string, { stateKey: string; syncedAt: number }>();
    private static _pendingSyncs = new Map<string, Promise<any>>();

    /**
     * Clear cached persisted animation state across scene transitions.
     * @returns {void}
     */
    static clearState(): void {
        this._activeStates.clear();
        this._pendingSyncs.clear();
    }

    /**
     * Get the canonical Sequencer effect name for a template or region document.
     * @param {Document|string} target - Target document or document ID
     * @returns {string} Unique effect name
     */
    static getEffectName(target: { id?: string | null } | string | null | undefined): string {
        const id = nonEmptyString(target) ?? (target as { id?: string | null } | null | undefined)?.id ?? "";
        return `bbc-persisted-${id}`;
    }

    /**
     * Play or synchronize a persistent Sequencer animation onto a placed template or region.
     * Serializes per-document sync operations and skips redundant teardown/recreation when visual state is unchanged.
     * @param {Document|PlaceableObject} target - The placed template or region document or placeable
     * @returns {Promise<any>}
     */
    static async syncPersistedAnimation(target: any): Promise<any> {
        if (!target) return;
        const doc = target?.document ? target.document : target;
        const docId = doc?.id;
        if (!docId) return;

        const previous = this._pendingSyncs.get(docId) ?? Promise.resolve();
        const current = previous
            .catch(() => {})
            .then(() => this._executeSync(doc, docId));

        this._pendingSyncs.set(docId, current);
        try {
            return await current;
        } finally {
            if (this._pendingSyncs.get(docId) === current) {
                this._pendingSyncs.delete(docId);
            }
        }
    }

    /**
     * Execute the serialized synchronization step for a single template or region document.
     * @private
     * @param {Document} doc - Concrete template or region document
     * @param {string} docId - Concrete document ID
     * @returns {Promise<any>}
     */
    private static async _executeSync(doc: any, docId: string): Promise<any> {
        const bbcFlags = doc.flags?.bbc ?? {};
        const isPersisted = Boolean(bbcFlags.persist);
        const effectName = this.getEffectName(docId);

        if (!isPersisted) {
            await this.endPersistedAnimation(docId);
            return;
        }

        if (!game?.modules?.get("sequencer")?.active) {
            log.debug("PersistedAnimationManager | Sequencer is not active, skipping persistent effect.");
            return;
        }

        const detected = adapter.crosshair.detectProperties(doc) as any;
        const shapeType = detected.type ?? "circle";
        const { factor, gridUnits } = adapter.crosshair.getTemplatePixelFactor();
        const pxPerFoot = adapter.crosshair.pixelsPerDistance;

        let resolvedFile = "";
        let widthPx = 100;
        let heightPx = 100;
        let anchor = { x: 0.5, y: 0.5 };
        const supportsRotation = adapter.crosshair.supportsShapeRotation(shapeType);
        const location = { x: detected.x ?? 0, y: detected.y ?? 0 };
        const rotation = supportsRotation ? (detected.direction ?? 0) : 0;

        switch (shapeType) {
            case "cone": {
                const coneKey = nonEmptyString(bbcFlags.coneFile) ?? "eskie.crosshair.cone.thin.fantasy_01.white.full";
                resolvedFile = nonEmptyString(closest(coneKey)) ?? "";
                const dist = detected.distance ?? 30;
                const angle = detected.angle ?? 53.13;
                const rad = (angle * Math.PI) / 180;
                const lengthPx = dist * pxPerFoot;
                const spreadPx = 2 * lengthPx * Math.tan(rad / 2);
                widthPx = lengthPx;
                heightPx = spreadPx;
                anchor = { x: 0, y: 0.5 };
                break;
            }
            case "ray": {
                const rayKey = nonEmptyString(bbcFlags.rayFile) ?? "eskie.crosshair.ray.fantasy_01.white";
                resolvedFile = nonEmptyString(closest(rayKey)) ?? "";
                const dist = detected.distance ?? 30;
                const width = detected.width ?? 5;
                widthPx = dist * pxPerFoot;
                heightPx = width * pxPerFoot;
                anchor = { x: 0, y: 0.5 };
                break;
            }
            case "square":
            case "rect": {
                const dist = detected.distance ?? 30;
                const width = detected.width ?? dist;
                resolvedFile = nonEmptyString(resolveRectangleAsset(bbcFlags.rectangleFile ?? bbcFlags.squareFile ?? "eskie.crosshair.rectangle.fantasy_01.white", dist, width)) ?? "";
                widthPx = dist * pxPerFoot;
                heightPx = width * pxPerFoot;
                anchor = { x: 0, y: 0 };
                break;
            }
            case "circle":
            default: {
                const radius = Math.round(detected.radius ?? 20);
                resolvedFile = nonEmptyString(resolveCircleAsset(bbcFlags.circleFile ?? "eskie.crosshair.circle.fantasy_01.white.full", radius)) ?? "";
                const diameterPx = (radius * 2) * pxPerFoot;
                widthPx = diameterPx;
                heightPx = diameterPx;
                anchor = { x: 0.5, y: 0.5 };
                break;
            }
        }

        if (!resolvedFile) {
            log.debug(`PersistedAnimationManager | Could not resolve file for "${effectName}".`);
            await this.endPersistedAnimation(docId);
            return;
        }

        const stateKey = JSON.stringify({
            file: resolvedFile,
            x: location.x,
            y: location.y,
            rotation,
            width: widthPx * factor,
            height: heightPx * factor,
            gridUnits: Boolean(gridUnits),
            anchor
        });

        const cached = this._activeStates.get(docId);
        const existingEffects = Sequencer?.EffectManager?.getEffects?.({ name: effectName });
        const recentlySynced = Boolean(cached && cached.stateKey === stateKey && (Date.now() - cached.syncedAt) < 2000);
        const hasLiveEffect = existingEffects ? existingEffects.length > 0 : Boolean(cached);
        if (cached?.stateKey === stateKey && (hasLiveEffect || recentlySynced)) {
            log.debug(`PersistedAnimationManager | Persisted effect "${effectName}" already matches current state. Skipping redundant recreation.`);
            return;
        }

        const hadExisting = hasLiveEffect || Boolean(cached);

        // Await teardown of any existing persisted effect before creating a replacement
        await this.endPersistedAnimation(docId);

        // Clean up any remaining interactive preview crosshair effects on canvas
        if (Sequencer?.EffectManager?.endEffects) {
            try {
                const previewIds = [
                    "Crosshair",
                    "Cone Crosshair",
                    "Ray Crosshair",
                    "Square Crosshair",
                    "Circle Crosshair",
                    bbcFlags.itemName,
                    bbcFlags.id
                ].filter(Boolean);
                const endTasks: Promise<unknown>[] = [];
                for (const name of new Set(previewIds)) {
                    endTasks.push(Promise.resolve(Sequencer.EffectManager.endEffects({ name })));
                    endTasks.push(Promise.resolve(Sequencer.EffectManager.endEffects({ name: `${name}-line` })));
                    endTasks.push(Promise.resolve(Sequencer.EffectManager.endEffects({ name: `${name}-icon` })));
                }
                await Promise.all(endTasks);
            } catch (e) {
                log.debug("PersistedAnimationManager.syncPersistedAnimation | Error ending preview effects:", e);
            }
        }

        // Yield one animation frame after destroying an existing persisted sprite so PIXI's ticker flushes cleanly
        if (hadExisting && window?.requestAnimationFrame) {
            await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
        }

        this._activeStates.set(docId, { stateKey, syncedAt: Date.now() });

        const seq = new Sequence();
        seq.effect()
            .name(effectName)
            .file(resolvedFile)
            .atLocation(location)
            .rotate(-rotation)
            .anchor(anchor)
            .size({ width: widthPx * factor, height: heightPx * factor }, { gridUnits: Boolean(gridUnits) })
            .opacity(0.8)
            .belowTokens()
            .persist();

        return seq.play();
    }

    /**
     * Stop and remove persistent Sequencer effects associated with a template or region.
     * @param {Document|string} target - Target document or document ID
     * @returns {Promise<void>}
     */
    static async endPersistedAnimation(target: { id?: string | null } | string | null | undefined): Promise<void> {
        const id = nonEmptyString(target) ?? (target as { id?: string | null } | null | undefined)?.id ?? "";
        if (!id) return;
        this._activeStates.delete(id);
        const effectName = this.getEffectName(id);

        if (game?.modules?.get("sequencer")?.active) {
            try {
                if (Sequencer?.EffectManager?.endEffects) {
                    await Sequencer.EffectManager.endEffects({ name: effectName });
                }
            } catch (e) {
                log.debug("PersistedAnimationManager.endPersistedAnimation | Error ending effect:", e);
            }
        }
    }
}
