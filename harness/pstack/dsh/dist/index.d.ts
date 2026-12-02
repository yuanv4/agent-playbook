/**
 * dsh-pstack: DeepSeek Harness port of official pstack.
 * Function/namespace plugin: named apply, no default export.
 */
import type { Context } from '@deepseek-ai/cordis';
import { Config, type Config as PluginConfig } from './plugin-config.ts';
export declare const name = "dsh-pstack";
export declare const inject: string[];
export { Config };
export type { PluginConfig as ConfigType };
export declare function apply(ctx: Context, config?: PluginConfig): void;
