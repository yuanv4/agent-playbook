import type { Context } from '@deepseek-ai/cordis';
import { Config, type Config as PluginConfig } from './plugin-config.ts';
export declare const name = "dsh-playbook";
export declare const inject: string[];
export { Config };
export declare function apply(ctx: Context, config?: PluginConfig): void;
