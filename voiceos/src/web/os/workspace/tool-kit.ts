import { type CollectionOptions, defineCollection } from './collection.js';
import {
	defineMutation,
	defineTool,
	type Fields,
	type MutationOptions,
	type NoFields,
	type ToolOptions,
} from './define-tool.js';

/**
 * The define functions with an app's API client type fixed once, so tools infer their fields and data and
 * never spell out generics: `export const { defineTool, defineCollection, … } = toolKit<Api>();`
 */
export const toolKit = <Api>() => ({
	defineTool: <F extends Fields = NoFields, D = unknown>(options: ToolOptions<F, D, Api>) =>
		defineTool<F, D, Api>(options),
	defineCollection: <F extends Fields, D, R>(options: CollectionOptions<F, D, R, Api>) =>
		defineCollection<F, D, R, Api>(options),
	defineMutation: <F extends Fields>(options: MutationOptions<F, Api>) =>
		defineMutation<F, Api>(options),
});
