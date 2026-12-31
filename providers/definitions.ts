/**
 * Every provider pi-free registers itself, for a host that offers them all.
 * On Pi each `providers/<name>/<name>.ts` registers its own.
 */

import type { ProviderDefinition } from "../lib/provider-definition.ts";
import { agnesDefinition } from "./agnes/agnes-models.ts";
import { amdTokenlabDefinition } from "./amd-tokenlab/amd-tokenlab-models.ts";
import { anyapiDefinition } from "./anyapi/anyapi-models.ts";
import { baiDefinition } from "./bai/bai-models.ts";
import { clineDefinition } from "./cline/cline-definition.ts";
import { commandcodeDefinition } from "./commandcode/commandcode-models.ts";
import { deepinfraDefinition } from "./deepinfra/deepinfra-models.ts";
import { fastrouterDefinition } from "./fastrouter/fastrouter-models.ts";
import { gmiDefinition } from "./gmi/gmi-models.ts";
import { inferxDefinition } from "./inferx/inferx-models.ts";
import { infronDefinition } from "./infron/infron-models.ts";
import { kiloDefinition } from "./kilo/kilo-definition.ts";
import { llm7Definition } from "./llm7/llm7-models.ts";
import { mergeDefinition } from "./merge/merge-models.ts";
import { novitaDefinition } from "./novita/novita-models.ts";
import { ollamaDefinition } from "./ollama/ollama-models.ts";
import { opencodeFreeDefinition } from "./opencode-free/opencode-free-models.ts";
import { opengatewayDefinition } from "./opengateway/opengateway-models.ts";
import { orcarouterDefinition } from "./orcarouter/orcarouter-models.ts";
import { requestyDefinition } from "./requesty/requesty-models.ts";
import { routewayDefinition } from "./routeway/routeway-models.ts";
import { sambanovaDefinition } from "./sambanova/sambanova-models.ts";
import { stepfunDefinition } from "./stepfun/stepfun-models.ts";
import { tokenrouterDefinition } from "./tokenrouter/tokenrouter-models.ts";
import { trustedrouterDefinition } from "./trustedrouter/trustedrouter-models.ts";
import { veniceDefinition } from "./venice/venice-models.ts";
import { xkiroDefinition } from "./xkiro/xkiro-models.ts";
import { zenmuxDefinition } from "./zenmux/zenmux-models.ts";

export const PROVIDER_DEFINITIONS: readonly ProviderDefinition[] = [
	kiloDefinition,
	opencodeFreeDefinition,
	ollamaDefinition,
	clineDefinition,
	zenmuxDefinition,
	llm7Definition,
	deepinfraDefinition,
	sambanovaDefinition,
	novitaDefinition,
	veniceDefinition,
	infronDefinition,
	mergeDefinition,
	commandcodeDefinition,
	fastrouterDefinition,
	requestyDefinition,
	stepfunDefinition,
	gmiDefinition,
	agnesDefinition,
	routewayDefinition,
	opengatewayDefinition(),
	tokenrouterDefinition,
	anyapiDefinition,
	baiDefinition,
	orcarouterDefinition,
	xkiroDefinition,
	inferxDefinition,
	amdTokenlabDefinition,
	trustedrouterDefinition,
];
