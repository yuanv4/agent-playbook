/**
 * Standard Schema v1 Config. Loader validates before apply.
 * Avoids a hard schemastery import so the package still typechecks without DSH.
 */
export interface Config {
    /** In-process subagent provider name. Default `spawn`. */
    spawnProvider?: string;
    agentPreset?: string;
    allowedAgentPresets?: string[];
}
export declare const Config: {
    '~standard': {
        version: 1;
        vendor: string;
        validate(value: unknown): {
            issues: {
                message: string;
            }[];
            value?: undefined;
        } | {
            value: {
                allowedAgentPresets?: any[] | undefined;
                agentPreset?: string | undefined;
                spawnProvider: string;
            };
            issues?: undefined;
        };
    };
};
