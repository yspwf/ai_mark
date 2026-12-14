import { buildGraph } from "./graph";
import { createRealBrain } from "./brain";
import { llm } from "./llm";

export const graph = buildGraph(createRealBrain(llm));
