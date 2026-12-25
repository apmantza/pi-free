/**
 * Models that gateways publish as ordinary text chat but that cannot drive a
 * coding agent. Their catalog rows carry no field that says so, so they are
 * listed by exact name. Anything a row does say (output modality, endpoint
 * type, tool support) belongs in the provider's own mapper, not here.
 */
const NOT_FOR_CODING: ReadonlySet<string> = new Set([
	// Returns a tool call and never any text.
	"toolcall",
	"toolcall-fast",
	// Safety classifiers: they answer with a verdict on the prompt.
	"llama-guard-4-12b",
	"gpt-oss-safeguard-20b",
	"gpt-oss-safeguard-120b",
	"nemotron-3.5-content-safety",
	"qwen3guard-gen-0.6b",
	"qwen3guard-gen-4b",
	"qwen3guard-gen-8b",
	"nemotron-3.5-decision",
	// Translate their input.
	"qwen-mt-plus",
	"qwen-mt-lite",
	"qwen-mt-flash",
	"command-a-translate",
	"command-a-translate-08-2025",
	// Do one fixed job on a text: summarize, extract, classify, compress.
	"summarize",
	"scaledown-summarize-1",
	"extract",
	"scaledown-extract-1",
	"classify",
	"compress",
	"conversation-summary",
	"document-structured-extraction",
	// Read or transcribe media.
	"qwen-vl-ocr",
	"qwen-vl-ocr-2025-11-20",
	"deepseek-ocr-2",
	"muse-voice-transcribe-1.0",
	// Image generators that Infron publishes with text output.
	"gemini-2.5-flash-image",
	"gemini-2.5-flash-image-preview",
]);

/**
 * Whether a published model can work as a coding agent, by its name without
 * the vendor prefix, the region (`@us-east-1`) or the variant (`:free`).
 */
export function isForCoding(modelId: string): boolean {
	const name = modelId.slice(modelId.lastIndexOf("/") + 1).toLowerCase();
	return !NOT_FOR_CODING.has(name.split(/[:@]/u, 1)[0] ?? name);
}
