# Changelog

All notable changes to the TypeScript SDK are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [5.1.0] — 2026-12-27

### Added

- **`APIError.step` names the request that failed.** A video, transcription
  or batch job and a file upload can send more than one kind of request. A
  video `wait()`, for example, sends a status check, then for some providers
  a file lookup, a download and a delete. An `APIError` from such a call now
  says which request the provider rejected. `step` is a `CallStep`:
  `"submit"`, `"upload"`, `"poll"`, `"file_retrieve"`, `"download"`,
  `"delete"` or `"cancel"`. No call of the TypeScript SDK sends a cancel
  request today.

  ```ts
  if (err instanceof APIError && err.statusCode === 404) {
    if (err.step === "poll") {
      // the job is gone
    } else if (err.step === "download") {
      // check the status again
    } else {
      // a step this code does not know
    }
  }
  ```

  - `step` is absent for every other call, such as a chat prompt, an image or
    a synchronous transcription.
  - One request of a batch submit carries no step: the request that creates
    a prompt cache before the batch is sent.
  - Only an `APIError` from a provider's reply has a step. A network error and
    a timeout name none.
  - A later minor version may add values, so branch with a default. A `never`
    exhaustiveness check over `CallStep` stops compiling when a value is
    added, until it handles the new value. The steps one call can return may
    change too: a provider can gain or lose a request.
  - Like `body`, `step` is not enumerable: `JSON.stringify(err)`,
    `Object.keys(err)` and `console.log(err)` give what they gave before.
    `message` is unchanged.
  - `new APIError({ ..., step: "download" })` builds one, for a test.
  - A failed delete arrives as a `VideoDeleteError`, which holds the video;
    the `APIError` with `step` `"delete"` is its `cause`.

## [5.0.0] — 2026-12-27

### Added

- **`ToolResult.isError`.** The property is `true` when the tool failed or
  the model called a tool that is not registered. The agent sets it, and
  leaves it unset on a result that succeeded. It is on the tool turn in
  `messages`, on the `tool_result` stream event and in a saved history.
  `saveHistory` writes `is_error` only when it is true, and `loadHistory`
  reads a history without the key as not an error, so a history saved by an
  earlier version still loads. A `ToolResult` you build yourself is sent as
  you built it: the SDK adds no `error: ` prefix and does not compare the
  flag with the text.


- **`APIError` has five new fields.** `provider` is the provider's name.
  `body` is the reply body as received. `type` and `reason` are the
  provider's error type and error reason, present when the reply carried
  them. `retryAfterMs` is the wait the reply named before a retry, in
  milliseconds. It is read from the `retry-after-ms` header, then from
  `retry-after`, which holds seconds or an HTTP date. The property is absent
  when the reply named no wait, and `0` when the reply said to retry now.
  Go, TypeScript and Rust report the same fields.

  ```ts
  try {
    await client.text.prompt("Which berth is free?");
  } catch (err) {
    if (err instanceof APIError && err.retryable) {
      const waitMs = err.retryAfterMs ?? 2000;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  ```

- **Every call type reports the same `APIError`.** Chat, stream, agent,
  batch, cache, image, music, speech, transcription, video and upload build
  the error for a failed reply in one place, so each carries every field
  above.
- **A failed models call keeps the provider's reply.** `ErrModelsUnavailable`
  and `ErrModelsScope` now have a `cause`: the `APIError` for the reply, with
  its `message`, `body` and `retryAfterMs`.

### Changed

- **BREAKING — a failed tool is marked as failed in the request.** When a
  tool throws, or the model calls a tool that is not registered, the next
  request tells the provider that the tool failed, where the provider has a
  field for it. The result text still starts with `error: `.
  - Anthropic: the `tool_result` block carries `"is_error": true`.
  - Google: the function response is `{"error": <text>}`; before, it was
    `{"result": <text>}`.
  - Bedrock: the `toolResult` carries `"status": "error"`. AWS documents this
    field for Amazon Nova and Anthropic Claude 3 and 4 models only.
  - OpenAI, Grok, Deepseek and the other Chat Completions providers have no
    such field. Their requests do not change.
  - A request after a successful tool is the same as before.
- **BREAKING — the `tool_call` post event of a tool that is not registered
  carries an error.** `err` is an `Error` with the message
  `unknown tool "<name>"` and `errType` is `error`, so middleware and
  telemetry record a failure. Before, the event had no error. The result text
  is `error: unknown tool "<name>"` with the name as the model wrote it, as
  before.
- **BREAKING — an aborted signal ends the run when a tool returns.** When the
  `signal` passed to `prompt` or `stream` on an agent has aborted by the time
  a tool returns or throws, the call rejects with the signal's reason. The
  tool's result is not recorded and not sent to the model, and the
  `tool_call` post event carries the reason as `err` and no `result`. Before,
  the result was recorded, a tool that threw its abort error produced an
  `error: ` result, and the next request was what rejected. A tool still
  receives no signal, so a slow tool runs to its end first. Any other value a
  tool throws becomes an error result, as before.
- **BREAKING — the `APIError` constructor takes one object.** The four
  positional arguments are replaced by an object with named fields.
  `provider`, `statusCode` and `message` are required. The new exported type
  is `APIErrorInit`.

  ```ts
  // Before
  new APIError(429, "rate limited", true);
  new APIError(400, "Unsupported request", false, "catalogue: veo-3 lists no last frame");

  // After
  new APIError({ provider: "anthropic", statusCode: 429, message: "rate limited", retryable: true });
  new APIError({
    provider: "google",
    statusCode: 400,
    message: "Unsupported request",
    hint: "catalogue: veo-3 lists no last frame",
  });
  ```

- **BREAKING — `APIError.message` is the provider's message text, and the
  reply body moves to `APIError.body`.** Before, `message` held the whole
  reply body. Now `message` holds the text the provider put in its error
  reply, and the new `body` field holds the reply body as received. When no
  message text can be read, `message` is `HTTP <status>`; see the next entry.
  `message` still ends with `; ` and the hint when
  the error has a hint. `body` is `""` for an error with no reply body.

  ```ts
  // Before
  try {
    await client.text.prompt("Which berth is free?");
  } catch (err) {
    if (err instanceof APIError) {
      const reply = JSON.parse(err.message);
      console.log(reply.error.message);
    }
  }

  // After
  try {
    await client.text.prompt("Which berth is free?");
  } catch (err) {
    if (err instanceof APIError) {
      console.log(err.message); // the provider's message text
      const reply = JSON.parse(err.body); // the reply body as received
    }
  }
  ```

  `body` is not an enumerable property, so `console.log(err)` and
  `JSON.stringify(err)` do not print it. A reply body can repeat parts of the
  request. Read `err.body` when you need it.

- **BREAKING — `APIError.message` is `HTTP <status>` when the reply has no
  readable message.** Examples are `HTTP 502` and `HTTP 404`. This covers a
  body that is not JSON, an empty body, and a JSON body whose message is
  absent, `null`, an object or an array. Before, `message` was the whole reply
  body, so printing the error printed the body. The reply body is in `body`,
  unchanged.

  ```ts
  // Before: message held the gateway's HTML page.
  if (err.message.includes("Bad Gateway")) { /* ... */ }

  // After: message is "HTTP 502". Read the status, or body for the page.
  if (err.statusCode === 502) { /* ... */ }
  ```

- **BREAKING — `APIError.retryable` follows the provider's own answer.** When
  the provider's reply carries a header that says whether to retry, that
  value is used. Anthropic sends `x-should-retry`. A 429 reply with
  `x-should-retry: false`, such as a spend limit, now has `retryable` false;
  before, it was true. Without such a header the rule is unchanged:
  `retryable` is true for status 429 and for 500 and above. No source change
  is needed.
- **BREAKING — a saved history with a tool result field of the wrong type is
  refused.** `loadHistory` and `agent.load` throw `MalformedWireDocumentError`
  when `is_error` of a tool result is present and is not `true` or `false`,
  or when `content` or `tool_use_id` is present and is not a string. `null`
  counts as a wrong type. Before, `is_error: "true"`, `1` and `null` were read
  as `false`, and a `content` of `42` was read as `"42"`. A history without
  the `is_error` key still loads, and so does every history that
  `saveHistory` wrote.

### Removed

- **BREAKING — `authQueryParam` is removed from the provider config.** The
  field was always an empty string: since 4.3.0 no provider takes its API key
  in the URL. Delete any read of it.

### Fixed

- **A model listing stops when the provider repeats a page marker.** When a
  reply names a page marker that this listing already sent,
  `models.provider(p).list()` throws `ErrModelsUnavailable`
  with the marker in the message, and no models. Before, the listing asked
  for the same pages without end.

### Security

- **BREAKING — the default client refuses a redirect to another origin.**
  When you set no function with `httpClient`, the SDK follows a redirect only
  when the target has the same scheme, host and port as the request that was
  redirected. A redirect to any other origin rejects with a `TypeError` that
  names the redirect status and the target's origin. Before, the runtime's
  `fetch` followed the redirect. It removes `Authorization` and cookies on
  another origin, and keeps every other header, so a key in `x-api-key` or
  `x-goog-api-key` reached the other host (seen with Bun 1.4.4 and Node 26).
  A base URL that redirects to another host, for example from `http` to
  `https`, now fails: set the final address as the base URL. The SDK stops
  after 10 redirects. Where the runtime does not show the target of a
  redirect, every redirect is refused. To get the old behaviour, supply the
  runtime's own function: `.httpClient(fetch)`. A function you supply keeps its own
  redirect policy. A video download follows a redirect to another host and
  sends no key or custom header there.

## [4.4.0] — 2026-12-22

### Added

- **Supply the function that sends the requests.** `client.httpClient(fetchFn)`
  takes a function with the signature of `fetch`. The client sends every
  provider request with it, and so does every batch, video and transcription
  handle the client returns. Use it to reach a provider through a proxy, with
  a custom certificate authority, with mutual TLS, or with your own tracing.
  The function must return a response whose body is a web stream, as `fetch`
  does. It receives the client's timeout and the call's `signal` in
  `init.signal`, so `client.timeout(ms)` still applies. The function applies
  its own redirect policy. When it throws, the request URL in the error
  message is replaced with the URL's host name. A client without
  `httpClient` sends with the global `fetch`, as before. The new exported
  type is `FetchFunction`, and `Provider` has a new optional `fetch` field: a
  handle you rebuild from a saved job id uses the global `fetch` unless you
  set that field.

  ```ts
  const client = openai(process.env.OPENAI_API_KEY!).httpClient(async (input, init) => {
    const started = performance.now();
    const response = await fetch(input, init);
    console.log(`${init?.method} ${response.status} in ${Math.round(performance.now() - started)} ms`);
    return response;
  });
  ```

- **Cancel any call with an `AbortSignal`.** Every call that sends a request
  takes `{ signal }` as its last argument: `prompt`, `stream` and `batch` on
  text, `prompt` and `stream` on an agent, `generate` on image, music and
  speech, `submit` and `transcribe` on transcription, `submit` on video,
  `run` on upload, and `list` and `get` on models. When the signal aborts,
  the request in flight stops and the call rejects with the signal's reason.
  A stream throws the reason from the loop that reads it. A signal that is
  already aborted rejects the call before any request is sent. The signal
  belongs to one call and is not kept on the builder. The new exported type
  is `CallOptions`.

  ```ts
  const controller = new AbortController();
  const reply = client.text.prompt("Which berth is free?", { signal: controller.signal });
  controller.abort();
  ```

- **`VideoHandle.wait` takes a signal.** `VideoWaitOptions` has a `signal`
  field. An abort stops the request in flight or the wait for the next poll.
- **An array form for the calls that take a list.** `text.batch`,
  `transcription.submit` and `transcription.transcribe` also accept one array
  followed by the options: `batch(["a", "b"], { signal })`. The form with
  separate arguments, `batch("a", "b")`, works as before.

### Security

- **The video download sends the API key only to the provider it polled.** `VideoHandle.wait` downloads the finished video from the
  address the provider's reply names. It sent the API key and your custom
  headers to that address, whatever its host. Now it sends them only when the
  address has the same scheme, host and port as the request it just made. A
  download from any other address is sent with no headers. This affects
  OpenRouter video, the one provider that uses this download. No API changed.

## [4.3.0] — 2026-12-21

### Added

- **Three image models.** `gemini-nano-banana-3` on Google, and
  `gpt-image-2.6-sunburst` and `gpt-image-2.6-flare` on OpenAI, are in the
  image model list. `gemini-nano-banana-3` is also in the model catalogue.
- **The `8K` image size.** `8K` is in the list of image sizes of
  `gemini-nano-banana-3`, beside `1K`, `2K` and `4K`. Set it with
  `.imageSize("8K")`.
- **Image background on Google.** `.background(s)` now works with Google:
  the value goes out as `imageConfig.background`. Before, the SDK refused it for Google with
  a validation error. The value is the provider's own spelling:
  Google takes `TRANSPARENT`, `OPAQUE` or `AUTO`, and OpenAI takes
  `transparent`, `opaque` or `auto`. Google documents the setting for
  `gemini-nano-banana-3`, where `TRANSPARENT` returns a PNG with an alpha
  channel.

### Fixed

- **A base URL that ends in `/` no longer produces `//` in the request path.**
  A client configured with `https://gateway.example/proxy/` sent requests to
  `/proxy//v1/...`. Every request now joins the base URL and the path with
  one slash.

### Security

- **The Google API key no longer travels in the URL.** Every request to
  Google now sends the key in the `x-goog-api-key` header. Before, the key was
  the `?key=` query parameter, which proxies, load balancers and request logs
  record. No API changed. A proxy or test server that read the key from
  `?key=` must read the header.

## [4.2.0] — 2026-11-29

This version was not published. Its changes ship in 4.3.0.

### Added

- **`Agent.stream`.** `bot.stream(msg)` runs the same tool loop as
  `bot.prompt(msg)` and streams each turn. It returns an `AgentStream`, an
  async iterable of `AgentEvent` values told apart by `type`: `"text_delta"`
  as each piece of text arrives, `"tool_call"` once the turn is complete and
  before the tool runs, `"tool_result"` after the tool ran, and `"turn_end"`
  with that turn's usage. After the loop, `response()` returns the same
  Response `prompt` would return, with usage summed over the turns, and
  `error()` returns any terminal error. Events are handed over one at a time:
  a tool runs only after the loop has taken its `"tool_call"` event, so a
  `break` at that event means the tool never runs. The call's turns join the
  history just before the last `"turn_end"`, so a `break` at that event keeps
  the call. An error, or a `break` before it, leaves the history unchanged and
  keeps the complete turns in `unsavedTurns`. Middleware sees the same
  events as for `prompt`. It works on Chat Completions providers; on another
  API shape it fails with a `ValidationError` that names the shape.
- **`StreamError`.** A stream that cannot be read to a complete turn throws a
  `StreamError` with a `kind`: `"too_large"`, `"incomplete"` or
  `"malformed"`. It is exported beside `APIError`.

### Changed

These change the behaviour of `Text.stream`.

- **Chat Completions streams report the whole response.** `response()` now
  carries every usage dimension the provider reports (cache, reasoning and
  cost as well as input and output), the response's `created` time, and the
  finish reason, as `prompt` does.
- **A Chat Completions stream must end with `[DONE]`.** A stream that ends
  without `data: [DONE]`, or without the blank line after it, now fails with
  `StreamError` kind `"incomplete"`. It succeeded before. Every live provider
  we tested ends its streams this way. The same holds for a stream whose
  provider ends it with a done event, such as Anthropic's `message_stop`.
- **Server-sent events are read to the specification.** A `data:` field
  without a space after the colon, CR line ends and a leading byte order mark
  are now read. An event with no blank line after it at the end of the stream
  is discarded. Invalid UTF-8 becomes U+FFFD.
- **16 MiB limits.** A stream that sends more than 16 MiB without completing an
  event, or whose rebuilt turn passes 16 MiB, fails with `StreamError` kind
  `"too_large"`.
- **Stopping a stream early cancels the response body** as well as the
  request.
- **`unsavedTurns` holds only complete turns.** After an `Agent.prompt` or
  `Agent.stream` call fails or is stopped, a model turn whose tool calls do
  not all have a result is left out, together with the results it already
  has. Before, such a turn was kept, and OpenAI rejects a history that holds
  it with a 400. The turns left are always valid to send. A tool that already ran
  is not undone, so a retry runs it again.
- **Node.js 22 or later.** `engines.node` is now `">=22"`, up from
  `">=18"`. Node.js 18 and 20 are past end of life; Node.js 22 is the
  oldest LTS line still supported.

## [4.1.2] — 2026-11-26

### Fixed

- **Image type on chat requests.** A chat image you pass with an empty MIME
  type is now typed from its first bytes: PNG, JPEG, GIF, WebP, AVIF, HEIC or
  SVG. It was sent with an empty type before. A type you state is always sent
  unchanged. This covers text, stream, agent and batch requests.

### Changed

- **New validation error for a chat image with no type.** A chat request now
  fails before it is sent when an image has an empty MIME type and its bytes
  match none of the formats above. The error names the image, for example
  `messages[0].parts[1]`. Set the image's MIME type to send it.
- **Batch errors name the request.** A validation error about a request's
  messages now starts with the request's position in the batch, for example
  `requests[2].messages[0].parts[1]`. It was `messages[0].parts[1]` before.
  One such request stops the whole batch before anything is sent, as before.

## [4.1.1] — 2026-11-26

### Fixed

- **Image type on OpenRouter results.** An OpenRouter image is now labelled
  with the type the reply names, for example `image/jpeg`. It was always
  labelled `image/png`.
- **Image type when the reply names none.** The type now comes from the
  image's first bytes: PNG, JPEG, GIF, WebP, AVIF, HEIC or SVG. An image that
  matches none is labelled `application/octet-stream`. It was labelled
  `image/png` before.
- **Image type on requests.** An image you pass with an empty MIME type is now
  typed from its first bytes, by the same formats. This covers image parts,
  the mask, the first and last frame of a video and reference images. It was
  sent as `image/png` before. A type you state is always sent unchanged.
- **File names in OpenAI image edits** now carry the extension of the image's
  type. A GIF, SVG, AVIF or HEIC file was named `.png` before, and a type
  outside these formats is now named `.bin`, not `.png`.

### Changed

- **New validation error for an image with no type.** A request now fails
  before it is sent when an image has an empty MIME type and its bytes match
  none of the formats above. The error names the image (`parts[0]`, `mask`,
  `last_frame` or `reference_images[0]`). Set the image's MIME type to send
  it. Such an image was sent as `image/png` before.

## [4.1.0] — 2026-11-25

### Added

- **Cost on image and video results.** `usage.cost` now holds the
  provider-reported charge in USD for OpenRouter and xAI image generation and
  for a finished OpenRouter or xAI video. It was always absent before. Other
  providers report no cost, and the field stays absent for them.
- **OpenRouter image model `google/gemini-nano-banana-2.1`**, with image input
  (up to 14 reference images).
- **OpenRouter video model `google/gemini-omni-1.2-flash`**: text to video and
  image to video with first and last frames, 3 to 15 seconds, 360p to 4K, 16:9
  and 9:16. A test call from the EU on 2026-11-16 failed with "Video generation
  failed"; calls from other regions have not been tested.
- **Reference images on OpenRouter video.** `addReferenceImage` now works on
  OpenRouter; the image is sent inline. `bytedance/seedance-2.5` is listed as
  taking reference images. On other OpenRouter video models the request is
  sent, and OpenRouter answers if the model cannot use them.
- **Reference images by HTTPS URL:** `video.addReferenceImageURL(url)`. OpenRouter fetches the image
  from the URL; the SDK does not download it. Every other video provider
  rejects a URL reference before sending the request.

### Changed

- **Reference images no longer force an 8-second video.** A set duration is
  sent as is; with no duration, Vertex Veo still asks for 8 seconds.
- **The reference-image limit is per model.** Vertex Veo models still take at
  most 3. Models with no stated limit are no longer capped at 3. The error
  message now names the model.
- **Reference images with a first or last frame** are still rejected before
  send on Vertex Veo, but the error is different: `ValidationError.field` is now
  `parts` instead of `reference_images`, and the message names the inputs
  Vertex has no request for. OpenRouter rejects the same mix the same way.
- **OpenRouter video models other than `bytedance/seedance-2.5`** and
  `google/gemini-omni-1.2-flash` now report `VideoHints.referenceImages` as unknown
  (`undefined`) instead of `false`: no source states it for them.

## [4.0.0] — 2026-11-15

### Added

- **`video.resume(id)` returns the handle for a job submitted in another
  process**, built from your own client: its key, base URL, headers and
  timeout, the builder's model, and its `raw` and `keepStored` choices.
  `new VideoHandle(id, client.provider)` does not typecheck, because
  `client.provider.name` is a `string`; use `resume` instead.
- **`video.audio(on)` turns a video's audio track on or off.** OpenRouter
  sends it as `generate_audio` and Vertex Veo as `parameters.generateAudio`.
  Without the call no field is sent, and the provider default applies. On other
  video providers it is rejected before send.

### Changed

- **BREAKING — `text.schema` is rejected before send when the provider cannot
  carry a schema, or when the schema is not valid JSON.** The call fails with
  `ValidationError` on field `schema` and sends nothing. Before, the schema
  was dropped and the call returned free text. Providers that take a schema:
  anthropic, azure, google, grok, mistral and openai.
- **The `google` default model is now `gemini-3.5-flash-lite`.** It replaces
  `gemini-2.5-flash`, which Google shuts down on 2026-12-01, at the same price.
  A call that names `gemini-2.5-flash` still sends it.

## [3.3.0] — 2026-11-07

### Added

- **`gemini-3-pro-image` on `google`.** The known models now list the stable
  Nano Banana Pro id, so calls to it are no longer flagged as unlisted.
- **`gemini-omni-1.2-flash` on `google`.** The known models now list it beside
  `gemini-omni-1.1-flash`, which Google routes to 1.2 from 2026-12-03.
- **`gemini-3.5-flash-lite` and `gemini-3.8-flash` on `google`.** The known models
  now list both, ahead of the `gemini-2.5-flash` and `gemini-2.5-pro` shutdown on
  2026-12-01.

### Changed

- A duration on Gemini Omni video is still rejected before send. The error now
  reads "llmkit sends no duration for Gemini Omni video".

## [3.2.0] — 2026-11-04

### Added

- **`previewRequest(text)` on `Image`, `Music`, `Speech` and `Video`
  returns the request body the builder would send, without sending it.** It
  is synchronous, needs no network and no real key: any non-empty key works.
  It runs the same checks as `generate` or `submit`, so an invalid request
  throws the same error, and it calls no middleware. It returns the body
  string only, never the URL or headers, which can carry the key. OpenAI
  image edits send a multipart body, so they throw a `ValidationError` on
  field `preview`. Example:
  `const body = c.image.model("gemini-2.5-flash-image").aspectRatio("16:9").previewRequest("a red fox")`.

- **`thinkingType(mode)` on `Text` and `Agent`, and `Request.thinkingType`,
  set Anthropic's `thinking.type`.** The modes are `adaptive`, `enabled`,
  `disabled` and `between_tools`; any other value fails before send. When
  set, it wins over the type that `reasoningEffort` or `thinkingBudget`
  sends. A Sonnet 5.5 caller turns thinking off with
  `c.text.model("claude-sonnet-5-5").reasoningEffort("low").thinkingType("between_tools")`.

## [3.1.0] — 2026-11-02

### Added

- **`providers.knownModels(name)` lists the models this SDK version states
  facts for, with no client, no API key and no network.** It returns a
  `ModelInfo[]` sorted by id, with `capabilities`, the hints and the model's
  label as `displayName`. The live fields (`description`, `contextWindow`,
  `raw` and the rest) are empty. A provider with no listed models returns
  an empty list; a name that is not a provider throws `ValidationError`.
  The list is not proof that the provider serves a model; use
  `client.models.provider(p).list()` for that.
- **`ModelInfo.music` holds a `MusicHints`** for a model the SDK lists for
  music generation: whether it takes lyrics, the maximum duration in
  seconds, the audio formats it can return, and whether it takes image
  parts. `lyrics` is absent when no source states it; `imageInput` is
  always `true` or `false`.
- **`SpeechHints.maxSpeakers`** is the number of speakers the model takes,
  or absent when no source states it. **`SpeechHints.rejects`** names the
  request options the SDK rejects before send for the model, from
  `"speakers"` and `"style"`, sorted.
- **`modelInfoToJSON(m)`** writes the JSON form the Go, TypeScript and Rust
  SDKs share: camelCase keys, `provider` as the provider name, and `null`
  for an absent or unknown value.
- **`Capabilities` gains `SpeechGeneration`, `MusicGeneration`,
  `VideoGeneration` and `Transcription`.** A model in a provider's image,
  speech, music or video model list carries that capability in
  `ModelInfo.capabilities`, from both `knownModels` and the live list, so
  `client.models.withCapability(Capabilities.SpeechGeneration)` finds
  speech models. `client.supports` answers the four from the provider's
  configuration. An exhaustive `switch` over `Capability` that ends in a
  `never` check stops compiling until it handles the four new values.
- **`ProviderInfo.capabilities`** lists what a provider offers, with no
  client and no API key, in the order `Capabilities` declares them.
  `Catalogue` is not listed.
- `knownModels` lists chat models only for providers with compiled chat
  facts (today Anthropic, Google and OpenAI).
- `ModelInfo.displayName` falls back to the model's label when the
  provider's model list carries no name.

### Changed

- A model's capabilities are listed in the order `Capabilities` declares
  them.

## [3.0.0] — 2026-11-02

### Added

- **`ModelInfo` carries what the SDK's catalogue states about a model.**
  `ModelInfo.image`, `video` and `speech` are set for a model the SDK lists
  for that capability, and `undefined` otherwise. `ImageHints` holds the
  aspect ratios, sizes and whether the model takes image parts. `VideoHints`
  holds the resolutions, aspect ratios, maximum duration in seconds, and
  whether the model takes a seed image, a last frame or reference images.
  `SpeechHints` holds whether the model takes a speech style. Each support
  fact is an optional `boolean`: `undefined` when no source states it. The
  values are hints: a request outside them is still sent.
- **`Event.modelUnlisted` marks a model the SDK does not list.** Image,
  speech, music, video, chat, stream, agent and batch set it on their pre and
  post middleware events. It is true when the SDK's model list does not hold
  the model for that provider, so no per-model check ran before the request
  was sent. It is not a telemetry attribute.
- **`ImageHints.maxInputImages` and `VideoHints.maxInputImages` report the
  input-image limit.** Each is the most input images the catalogue lists for
  the model, and absent when no source states a limit. `grok-imagine-video`
  reports 1. Read it from the model's hints:
  `const info = await c.models.provider({ name: "openai", apiKey }).get("gpt-image-1")`,
  then `info.image?.maxInputImages`.
- **`ProviderError` is exported from the package root.** It is the value
  type of `LiveResult.errors`, which no exported name could type before.
- **The package root exports the types a caller reaches from the client.**
  `Models` (`client.models`), `ScopedModels` (`client.models.provider(p)`),
  `Providers` (`client.providers`), `TextStream` (the return of
  `text.stream()`), `BatchOptions` (what `BatchHandle.wait` and `poll` take),
  `MiddlewareOp` (`Event.op`) and `MiddlewarePhase` (`Event.phase`) are
  type-only exports. `Providers` is the configured-provider class, and the
  lowercase `providers` namespace stays the keyless roster.
- **`ErrModelsNotSupported`, `ErrModelsUnavailable` and `ErrModelsScope` are
  exported.** The catalogue calls throw them. Test a caught error with
  `err instanceof ErrModelsNotSupported`.
- **The package root exports every builder and handle a caller reaches.**
  `BatchHandle` is a value export. `Speech`, `Transcription`, `Video`,
  `ProviderConfig` (the type of `client.provider`), `VideoWaitOptions` and
  `TranscriptionWaitOptions` (what the handles' `wait` takes) are type-only
  exports.
- **Video on `google` through Gemini Omni.** `gemini-omni-1.1-flash` makes a
  video from a text prompt on the Gemini Interactions API. It sends
  `.resolution(r)` and `.aspectRatio(r)`. The SDK rejects a duration, a seed
  image, a last frame or reference images before send. The video bytes arrive
  in the reply. `VideoResponse.usage` reports input, output and reasoning
  tokens.
- **`VideoHandle.wait` deletes the job that Gemini Omni stores.** Once
  `wait` has the video, it sends a DELETE for the stored job.
  `client.video.keepStored()` keeps the job. The handle records the choice
  in `VideoHandle.keepStored`, so a resumed `wait` applies it. When the
  delete fails, `wait` throws a `VideoDeleteError`, exported from the
  package root. It holds the job `id`, the finished `video` and the delete
  error in `cause`. Gemini Omni is the only provider that stores jobs, so
  `wait` on other providers is unchanged.
- **`video.duration(s)`, `resolution(r)` and `aspectRatio(r)` set the video
  length, resolution and aspect ratio.** OpenRouter, Grok and Vertex Veo send
  all three. Gemini Omni sends resolution and aspect ratio. Any other
  provider rejects a set option with a `ValidationError` before send. A
  value outside the model's hints is still sent.
- **`video.lastFrame(mime, data)` and `video.addReferenceImage(mime, data)`.**
  `lastFrame` sets the frame the video ends on. Send it with a first frame
  from `.image(...)`; Vertex Veo and OpenRouter send it.
  `addReferenceImage` adds an image of a person, character or product the
  video keeps. Vertex Veo takes up to 3, without a first or last frame, and
  only an 8-second duration. A provider whose request has no field for the
  input rejects it before send.
- **Multi-speaker speech and a speech style.** `speech.addSpeaker(name,
  voice)` declares a speaker, and `addLine(speaker, text)` adds a line it
  says. Declare exactly 2 speakers, and pass empty text to `generate`.
  Google takes multi-speaker requests. `addStyledLine(speaker, style, text)`
  gives one line a delivery style, such as "calm and relaxed".
  `style(s)` sets the style of a single-voice request. OpenAI and Google send
  a style; any other provider rejects it before send.
- **New provider capabilities.** Speech generation runs on `google` (Gemini
  TTS), `grok`, `minimax` and `openrouter`. Image and video generation run on
  `openrouter`.
- **`ProviderTurn` keeps the assistant turn as the provider wrote it.**
  `Response.providerTurn` and `Message.providerTurn` hold its JSON text in
  `wire` and its format in `wireShape`. The agent, and a loop that passes
  the message on, send the turn back unchanged on the next request.
  `saveHistory` and `loadHistory` keep it. A turn you write yourself has
  none, and the SDK builds it from the parts. Bedrock replies carry none.

- **`Response.created`.** The Unix time the provider reports, read from
  `created` (Chat Completions) or `created_at` (Responses); absent when the
  provider reports none.
- **`responseToolCalls(resp)`.** `text.request` sends `req.tools` and
  returns the model's tool calls without running them. Read them with
  `responseToolCalls(resp)`, exported from the package root.
- **BREAKING — `finishReason` on `ImageResponse`, `MusicResponse`,
  `SpeechResponse` and `VideoResponse` is renamed `providerFinishReason`.**
  The value is unchanged: the provider's string, verbatim.
- **BREAKING — a batch item reports its outcome in `state` and `cause`.**
  Each `Response` from `BatchHandle.wait` or `poll` has `state` `"succeeded"`
  or `"failed"`. A failed item has a `cause` (`JobFailure`) and no
  `finishReason` or `finishMessage`: the provider's failure status
  (`"errored"`, `"batch_expired"`, an error code) moved from `finishReason` to
  `cause.status`, and its error message from `finishMessage` to
  `cause.message`. Branch on `item.state === "failed"`.
- **BREAKING — `JobFailure.timedOut` is replaced by `JobFailure.code`.**
  `code` is a `JobFailureCode`: `"error"`, `"expired"`, `"cancelled"`,
  `"timeout"` or `"missing"`. `poll()` reports it too: an OpenAI batch whose
  status is `expired` has code `"expired"`, and `cancelled` has
  `"cancelled"`. The poll deadline still throws `PollTimeoutError`.
- `JobFailureCode` is exported from the package root.
- Batch items carry `id` and `model` from the provider's response body.
- **BREAKING — `Request` has no `user` field.** Put the final prompt as the
  last user turn of `messages`. The `ToolDefinition` (name, description and
  input schema of a tool) and `SafetySetting` types are exported from the
  package root.
- **BREAKING — `Part` has eight variants, and the audio keys are renamed.**
  `Part` is `{ text } | { image } | { file } | { toolCall } | { toolResult } |
  { lyrics } | { audioUrl } | { audio }`. A public audio URL moved from
  `{ audio: string }` to `{ audioUrl: string }`, and local audio bytes moved
  from `{ audioBytes: MediaRef }` to `{ audio: MediaRef }`. The `audio(url)`
  and `audioBytes(mime, raw)` constructors keep their names and return the new
  shapes. A `switch` over every `Part` key must handle `file`, `toolCall` and
  `toolResult`.
- Image, music, video and transcription reject a part kind they do not accept,
  before any HTTP call, with a `ValidationError` that names the kind, for
  example `parts[1]: image generation does not accept tool_call parts`. Image
  generation used to ignore a lyrics or audio part.
- The `WireRequest` type (the path, content headers and body of a chat
  request) is exported from the package root.
- **BREAKING — `PromptOptions` and `AgentOptions` are removed.** No public
  function took them. Every option of a chat call is a field of `Request`
  or a builder method (`.temperature(0.7)`).
- **BREAKING — `BatchHandle.wait` and `poll` take only `raw`,
  `pollIntervalMs`, `pollTimeoutMs` and `signal`.** Their options type no
  longer lists the sampling options, `caching` or `middleware`, which these
  methods never read. Set them on the `Text` builder before `.batch(...)`.
- **BREAKING — batch rejects an option the provider does not take**, with a
  `ValidationError`, before any HTTP call. It used to send it.
- **BREAKING — a request with no turn fails** with a `ValidationError` on
  field `messages`, before any HTTP call. It used to be sent.
- `.reasoningEffort("")` sets an empty effort: it is validated and sent like
  any other value. It used to be dropped. Unset sends none.
- A stream sends the request's content headers, such as the
  `anthropic-beta` that structured output needs. It used to drop them.
- Text, stream, the Agent and batch put the builder's model in
  `Request.model`. A Google resource cache is created for that model.
- **BREAKING — a chat request without max tokens sends none, except to
  Anthropic.** Every request used to carry `max_tokens: 4096` (or the
  provider's key for it) when you set none, so a long answer was cut at 4096
  tokens. Now the provider's own default applies. The Anthropic Messages API
  rejects a request without `max_tokens`, so an Anthropic request still sends
  4096 when you set none. To keep a cap, set it: `.maxTokens(4096)`.

- `response.id` and `response.model` carry the response id and the model the
  provider reports. `prompt`, `stream`, the agent and `decodeResponse` fill
  them, and `encodeResponse` writes them back. Each is `undefined` when the
  response carries none, as on Bedrock. `model` can differ from the requested
  model: OpenAI returns the dated snapshot, and Google returns the served
  version.
- `text.request(req)` sets the whole `Request` on the text builder: its model, system
  prompt, messages, tools, schema and options. It replaces what the chain set
  before it, the text, image and file parts included; a chain method after it
  changes its own field. A request from `decodeRequest` is sent unchanged by
  `.prompt("")`. Caching, its TTL, middleware, `raw` and
  `protocol` are kept.
- `text.cacheTTL(seconds)` and `agent.cacheTTL(seconds)` set how long the
  cache that `.caching()` creates lives. Google resource caching sends it on the cache-create request;
  without it, Google's default TTL (3600 s) applies. Other providers ignore
  it. Before, no chat call could set a TTL. The TTL is positive whole seconds: `0`, `-5`, `1.5`, `NaN` and
  `Infinity` fail the call with a `ValidationError` on field `cacheTTL`.
- `encodeRequest(provider, chatWireShape, request)` encodes a chat request
  for a provider's wire shape and returns a `WireRequest`: the path with the
  model filled in, the content headers, and the JSON body. It needs no key
  and makes no network call. An empty `chatWireShape` selects the provider's
  default. A provider with no chat wire shape, such as `assemblyai`, throws a
  `ValidationError` on `chatWireShape`.
- `decodeRequest(provider, chatWireShape, wire)` decodes an OpenAI Chat
  Completions request into a `Request`, the inverse of `encodeRequest`. It
  reads the model, a leading system turn, user and assistant turns with text
  content, and every option the provider takes. `max_tokens` and
  `max_completion_tokens` both set `maxTokens`. A bare-string `stop` is a
  one-item list, `"stream": false` is ignored, and a `developer` turn is the
  system turn for OpenAI and OpenRouter, whose APIs define that role; other
  providers reject it on the turn's role. An integer option takes an
  integral number in any notation, such as `4096.0`, and rejects a fraction.
  A number out of range, such as `1e999`, fails on its own field. Any other field, such as `"stream": true`, `tools`, `response_format` or a content list, throws a
  `ValidationError` that names it, for example `messages[1].tool_calls`.
  Every integer option (`max_tokens`, `top_k`, `thinking_budget`, `seed`) is
  read exactly over the 64-bit range: past `Number.MAX_SAFE_INTEGER` it is a
  `bigint`, below it a `number`. On a runtime that gives `JSON.parse` no
  number source text, such a value is rejected, never rounded. Other wire
  shapes throw on field `chatWireShape`.

- **Streaming with the Responses protocol.** A stream with `.protocol("responses")`
  now posts to `/v1/responses` and reads its events: text deltas, the finish
  status and token usage. It used to fail validation.

### Changed

- **BREAKING — a `Message` is a role plus ordered `parts`.** Text, images,
  files, tool calls and tool results are parts of `Message.parts`. One
  assistant turn can carry text and tool calls together. `Message.content`,
  `Message.toolCalls`, `Message.toolResult`, `Request.files`,
  `Request.images` and the `InputImage` type are removed; put the same
  content in `Message.parts`. `saveHistory` writes version 2, and
  `loadHistory` rejects a version 1 document.
- **BREAKING — `Response.text` is removed, and `Response.parts` holds the
  reply.** `parts` holds the assistant turn as ordered text and tool-call
  parts. `responseText(resp)` joins the text parts, and
  `responseToolCalls(resp)` returns the tool-call parts. Both are exported
  from the package root. Replace `resp.text` with `responseText(resp)`.
- **BREAKING — a failed agent call leaves the history unchanged.** Once an
  agent call has started, an error restores the history to what it was
  before the call. Before, the history kept the user turn, assistant turns
  and tool results of the failed call. The new `agent.unsavedTurns` returns
  those turns, in order. It is empty after a call that succeeded or was
  rejected before it started. The call throws the error that stopped it, as
  before.
- **BREAKING — every request times out after 600 seconds without data.**
  The client waits at most 600 seconds for the response headers, and for
  each next chunk of the body. A long stream that keeps sending does not time
  out. Before, a request waited with no limit. The new `client.timeout(ms)`
  sets another limit, and `client.timeout(0)` turns it off. A timeout
  rejects with a `DOMException` named `TimeoutError`. The new optional field
  `Provider.timeoutMs` holds the limit, and `0` turns it off.

- **BREAKING — a rejected request for a listed model names the facts it
  contradicts.** When the provider answers 400 or 422, `APIError.hint` names the
  stated facts the request contradicts, for example `catalogue:
  heygen/heygen-video-1 lists no last frame, at most 15 seconds`. It covers
  image input, aspect ratio and image size on image; image-to-video, last
  frame, reference images, maximum duration, resolution and aspect ratio on
  video; and speech style on speech. `message` appends `; ` and the hint, so
  code that matched the whole message sees new text. `APIError` takes the
  hint as an optional fourth constructor argument. The hint is `undefined`
  for a model the SDK does not list, for a fact no source states, and for
  any other status.
  Middleware post events get the same error, hint included; its `cause` is the error without the hint.

- **BREAKING — `models.list()` lists models live, and the compiled-in list
  is gone.** `client.models.list()` calls each configured provider's models
  endpoint and resolves to a `LiveResult`: the models from every provider
  that answered, plus a per-provider `errors` map. It takes the place of
  `models.live()`, which is removed. The synchronous `models.list()` and
  `models.get(id)`, which read a list compiled into the SDK, are removed. Use
  `client.models.provider(p).get(id)` to look up one model. Vertex and
  Bedrock still report a `ProviderError` with `kind` `"not_supported"` in
  `LiveResult.errors`.
- **Each client caches the live model list for one hour.** A repeat
  `models.list()` or `provider(p).list()` within the hour makes no HTTP
  call, and `provider(p).get(id)` answers from the cached list when it holds
  the id. A failed call is not cached. Each list is kept per provider, base URL
  and API key, so a call sent to another endpoint or with another key
  makes its own request. The new `models.fresh()` makes the
  call again and refills the cache; it carries through `provider(p)`. Sends
  never read the cache. A list served from the cache fires no middleware
  event.
- **BREAKING — a model that states it lacks a feature no longer blocks the
  request by itself.** A seed image, a last frame, reference images, image
  parts or a speech style sent to such a listed model now reaches the
  provider, which answers. The SDK still rejects it before sending where the
  provider ignores the field without an error, such as a speech style on
  OpenRouter. Where the provider's request has no field for the input, the
  `ValidationError` says so, for example `zhipu has no seed frame request`.
  A request with two such inputs reads `grok has no seed frame and last
  frame request`. The speaker-count and image-count limits are unchanged.

- **BREAKING — `decodeRequest` reads an integer option's decimal text
  exactly.** `max_tokens`, `seed` and `top_k` are read from the number's
  source text as digits times a power of ten, never as a double.
  `9007199254740993.0` and `9.007199254740993e15` decode to
  `9007199254740993n`; before, they rounded to `9007199254740992n`. A fraction
  such as `9007199254740991.5` is a `ValidationError`; before, it rounded to a
  whole number and was accepted. A value outside int64 is still a
  `ValidationError`, and `1e3` and `5.0` still decode to `1000` and `5`. On a
  runtime whose `JSON.parse` reviver gets no source text, an integer option
  past 2^53 is a `ValidationError`, as before.

- **BREAKING — `Response.finishReason` is a canonical `FinishReason`.** It
  holds one of five values shared by every provider: `"stop"`, `"length"`,
  `"tool_calls"`, `"content_filter"` or `"other"`, and is absent when the
  provider reported none. Anthropic `end_turn` is `"stop"`, Anthropic
  `refusal` and Google `SAFETY`, `RECITATION`, `BLOCKLIST`,
  `PROHIBITED_CONTENT` and `SPII` are `"content_filter"`, and a Responses
  `incomplete` is `"length"` or `"content_filter"` by its
  `incomplete_details.reason`. A value
  with no canonical meaning is `"other"`. The provider's own string moved to
  `Response.providerFinishReason`. A comparison such as
  `resp.finishReason === "end_turn"` no longer typechecks; compare
  `resp.finishReason === "stop"`, or read `resp.providerFinishReason`.
  `FinishReason` is exported from the package root.
- **BREAKING — `encodeResponse` writes the target format's own finish
  reason.** It keeps `providerFinishReason` when the target format has that
  value with the same meaning, so a same-format round trip is exact, and
  otherwise writes that format's value for the canonical reason: an Anthropic
  `end_turn` encoded for OpenAI is `stop`. A reason the target format cannot
  express is written as that format's fallback value: `"other"` is `stop`
  for OpenAI, `end_turn` for Anthropic and Bedrock, `OTHER` for Google and
  `completed` for Responses; `"tool_calls"` is `STOP` for Google and
  `completed` for Responses; `"content_filter"` is `end_turn` for Bedrock.
- **`Response.chatWireShape` names the format a reply was decoded from,**
  such as `"ChatAnthropic"`. One-shot, stream, batch and agent replies set it;
  it is absent on a `Response` you build yourself. When it equals the target
  format, `encodeResponse` writes `providerFinishReason` verbatim even when the
  value has no canonical meaning: an Anthropic `pause_turn` decodes as
  `"other"` and encodes back as `pause_turn`.
- **BREAKING — `encodeResponse` rejects a format the provider does not
  serve.** It throws a `ValidationError` with `field` `"chatWireShape"`, for example
  for `encodeResponse("vertex", ...)`, since Vertex serves no chat format.
  `encodeResponse("openai", "ChatOpenAI", resp)` is unchanged.
- **BREAKING — `parseMusicResponse` takes the provider spec.** The
  signature is `parseMusicResponse(wireShape, fallbackMime, cfg, raw)`; the
  Vertex and Gemini parsers read the finish reason and message at the
  provider's declared paths. Vertex reads `predictions[0].raiFilteredReason`.
- **`encodeResponse` for OpenAI Chat Completions writes `object`
  (`"chat.completion"`), `choices[0].index` (`0`), `choices[0].message.role`
  (`"assistant"`) and, when the response has one, `created`.**
- **Bedrock replies now report a finish reason.** `finishReason` and
  `providerFinishReason` are read from `stopReason`, and `encodeResponse`
  writes it.

- **BREAKING — `ToolCall.input` is the arguments' JSON text.** `input` is a
  `string`, the text the provider sent: key order, number spelling and
  escapes are kept, so an integer past `Number.MAX_SAFE_INTEGER` is not
  rounded. `toolCallInput(call)` returns the parsed value. `inputJson` is
  removed. A tool call you build sets `input` to JSON text, for example
  `input: '{"city":"Oslo"}'`.
- **BREAKING — a finished `agent.prompt(...)` replaces the history** with
  its own turns, as in Go and Rust; it no longer appends to it. When two calls
  overlap, the one that finishes last sets `agent.messages`.
- A tool call's arguments go out as their text in Anthropic, Google and
  Bedrock request bodies, in `encodeResponse` and in `saveHistory`, without
  the spaces between tokens: `{"city": "Oslo"}` is sent as `{"city":"Oslo"}`.
  The next agent request replays the provider's own turn with its arguments
  as the provider wrote them; it used to round an integer past
  `Number.MAX_SAFE_INTEGER`. OpenAI's string arguments keep their spaces.
- A tool call with no input, input `"null"` or input `""` sends `{}` in every
  request. `""` used to throw a `ValidationError`.
- **BREAKING — a provider's `"input": ""` is an argument value.** In an
  Anthropic, Google or Bedrock reply, the call's `input` is `'""'`, and the
  next request sends it. It used to decode as no input. Only `null` reads as
  no input.
- **BREAKING — U+2028 and U+2029 are written as `\u2028` and `\u2029`** in every key
  and string the SDK writes: prompt text, OpenAI's string tool-call
  arguments, image, speech, music, video, transcription and caching bodies,
  and the telemetry export. A provider's own text, such as a tool call's
  arguments or a replayed turn, is escaped too: it keeps the same JSON value.
  These are the bytes the Go SDK sends. They used to go out as the
  characters.
- **BREAKING — `Request.seed` is `number | bigint`.** A seed is a 64-bit
  value, and a `number` holds an integer exactly only up to
  `Number.MAX_SAFE_INTEGER`. `decodeRequest` gives a larger seed as a
  `bigint`, and every request writes a `bigint` seed as its digits.
  Code that reads `request.seed` as a `number`, such as
  `request.seed + 1`, no longer typechecks; check `typeof` first. The
  `seed(n)` chain method takes a `number | bigint` too.
- **BREAKING — every integer the caller writes is `number | bigint`.** Go
  and Rust take these as 64-bit integers, and a `number` stops at
  `Number.MAX_SAFE_INTEGER`. An integer the SDK returns, such as
  `Response.created` or `ModelInfo.contextWindow`, stays a `number`. The
  widened public types are:
  - `Request.maxTokens`, `Request.topK` and `Request.thinkingBudget`,
    beside `Request.seed`.
  - The chain methods `maxTokens`, `topK`, `thinkingBudget` and `seed` on
    `Text` and `Agent`, `maxToolIterations` on `Agent`, `count` on `Image`
    and `duration` on `Video`.
  - `AgentSendOptions.maxToolIterations`.

  Code that reads one of the `Request` fields as a `number`, such as
  `request.maxTokens + 1`, no longer typechecks; check `typeof` first.
  Every request writes a `bigint` as its digits.
- **BREAKING — an empty text part is a `ValidationError` on every request
  and in `saveHistory`,** naming the part, for example `parts[0]`: chat,
  image, music, video and transcription. A chat request used to send
  `content: ""`, and the others sent the part. Speech takes no parts.
- **BREAKING — `saveHistory` throws a `ValidationError` for a part that sets
  no kind or two kinds,** naming the part. A part with no kind used to throw
  a `TypeError`, and a part with two kinds was saved with one.
- **BREAKING — a saved provider turn must be one JSON value of its format's
  kind.** `loadHistory` and every request (`text`, stream, batch, the Agent,
  `encodeRequest`) throw a `ValidationError` on `messages[i].provider_turn`
  when the turn's text is not JSON, or is an object where the format replays
  an array (Anthropic, Responses) or an array where it replays an object
  (OpenAI Chat Completions, Google). Such a turn used to be rebuilt from the
  message's parts, or sent as it was.
- **BREAKING — an empty `lyrics` or `audioUrl` part is a `ValidationError`**
  with "empty part", on `parts[i]` at request and on `messages[i].parts[j]`
  in `saveHistory`, as in Go. Both used to be accepted.
- **BREAKING — a Part key is set when its value is not `undefined`, `null`
  or `""`,** as in Go. Every check and encoder reads a part's kind this way.
  A part with an extra key set to `undefined` or `null`, such as
  `{ text: "hi", image: undefined }`, is accepted as its one set kind; it
  used to be rejected as setting two kinds. A part whose `text` is
  `undefined` is rejected as "empty part". The "sets X and Y" message lists
  the kinds in variant order, not key order.
- **BREAKING — `responseText` counts a part's text only when text is its one
  kind.** `{ parts: [{ text: "a", toolCall }] }` gives `""`; it used to give
  `"a"`. The request encoder reads an assistant turn's text the same way. A
  user turn `{ text: "", toolCall }` and an assistant turn
  `{ text: "", toolResult }` fail the role check; they used to pass as text
  parts.

- **BREAKING — a mask is accepted only on an OpenAI request with reference images.** A
  mask on any other image request is rejected before the request is sent.

- **BREAKING — image input limits are per model, and the provider-level count is gone.**
  The provider-level count mixed two kinds of number: wire limits, and
  provider maxima (Google 14, OpenAI and Grok 16) that no source confirmed.
  When a provider raised its limit, image generation rejected calls the
  provider would accept. Image generation now rejects image parts for a
  model that takes none (OpenRouter, Recraft and Vertex models). It rejects
  more images than the model's limit when the catalogue states one. Every
  other model sends all image parts and lets the provider decide.
  Migration: read `ModelInfo.image?.imageInput` and
  `ModelInfo.image?.maxInputImages` instead of the provider-level count.

- **Text parts join with a newline.** The text builder joins parts added with
  `.text(...)` and the prompt with a newline. It used to join them with nothing,
  so the request no longer depends on which SDK sent it.

- **BREAKING — an unreported usage dimension or finish signal is now absent, not zero.**
  The six `Usage` dimensions (input, output, cache read, cache write, reasoning,
  cost) and the finish reason / finish message on every response container are
  now `number | undefined` / `string | undefined`. Previously a provider that reported no
  cached tokens and one that never mentioned caching both produced `0`, and an
  unreported cost read as a free request.

  Migration: `resp.usage.input` may be `undefined`; guard with `!== undefined` rather than treating a missing count as `0`.

  Aggregation across agent turns is **absorbing** — a total is reported only when
  every turn reported that dimension, so a partial sum is never presented as a
  total. Telemetry now exports a usage attribute when the value is *reported*,
  zero included, instead of when it is greater than zero.

### Removed

- **BREAKING — Vertex image generation removed.** Google shut down the Imagen endpoints.
  Image generation on Vertex now fails with a validation error before any
  request is sent. Vertex music and video are unchanged, and the Vertex default
  model is now `lyria-002`.
- **BREAKING — the image safety filter is removed.** `Image.safetyFilter` is
  gone. No provider accepted a safety threshold, so every call threw a
  `ValidationError`. Delete the call; `Image.safetySettings` stays.
- **BREAKING — the config lookups and their types are no longer exported.**
  `imageGenConfig`, `videoGenConfig`, `musicGenConfig`, `speechGenConfig` and
  `cachingConfig` are gone. So are the types only they return:
  `ImageGenDef`, `ImageModelDef`, `ImageInputMode`, `ImageOutputMode`,
  `VideoGenDef`, `VideoModelDef`, `VideoWireShape`, `VideoOutputDelivery`,
  `MusicGenDef`, `MusicModelDef`, `SpeechGenDef`, `SpeechModelDef`,
  `CachingDef`, `CachingMode` and `CachingLifecycle`. Read model facts from
  the `ModelInfo` hints:
  `const info = await c.models.provider({ name: "openai", apiKey }).get("gpt-image-1")`,
  then `info.image?.maxInputImages`. In place of `cachingConfig`, ask
  `client.supports("caching")`.
- **BREAKING — `ImageOptions`, `MusicOptions` and `SpeechOptions` are no
  longer exported.** No exported function took them. Set the same options on
  the `Image`, `Music` and `Speech` builders.
- **BREAKING — Google video no longer runs the Veo preview models.** Google
  shut down the Gemini API Veo preview models, such as
  `veo-3.1-generate-preview`. A 2.x call that names one now fails. The
  `google` provider now serves `gemini-omni-1.1-flash` on the Interactions API
  (see Added). It takes text only. The SDK rejects a seed image before send,
  as it did for Veo. Veo stays available on Vertex.
- **BREAKING — `ImageRequest`, `MusicRequest` and `SpeechRequest` are no
  longer exported.** No exported function took them. Build each request on
  the `Image`, `Music` and `Speech` builders.
- **BREAKING — the `@aktagon/llmkit-ts/builders` entry point is removed.**
  Import from `@aktagon/llmkit-ts`, which exports every name a caller
  reaches. `DEFAULT_TIMEOUT_MS` is gone: no exported signature names it, and
  a client still waits 600000 ms by default.
- **BREAKING — the builder, catalogue and stream constructors are no longer
  declared.** `Text`, `Image`, `Music`, `Speech`, `Transcription`, `Video`,
  `Agent`, `Upload`, `Models`, `ScopedModels`, `Providers` and `TextStream`
  took the client or builder state. Get each object from the client, such as
  `client.text`, `client.models.provider(p)` or `client.text.stream(prompt)`.
- **BREAKING — `Text`, `Image`, `Music`, `Agent` and `Upload` are type-only
  exports.** So are the new `Speech`, `Transcription` and `Video`. A value
  export let `new Text()` compile, and the object failed at runtime. Name the
  types in annotations, and get each builder from the client.

### Fixed

- **The package typechecks under Node ESM resolution.** A consumer with
  `"moduleResolution": "nodenext"` and `skipLibCheck: false` failed with
  TS2834 in `dist/providers/batch.d.ts` and `options.d.ts`. Those
  declarations imported `"./providers"` without the file extension. They now
  import `"./providers.ts"`, as the other declarations do.
- `agent.prompt(...)` leaves the history unchanged when it rejects the
  request, for example an option the provider does not take. The rejected
  user turn used to stay in the history, so the next prompt sent two user
  turns.
- A provider name such as `toString` or `constructor` is an unknown
  provider: `encodeRequest`, `decodeRequest`, `encodeResponse` and the agent
  throw a `ValidationError` on field `provider`. The provider table was a
  plain object, so these names found `Object.prototype`'s members and failed
  later with a `TypeError`, or not at all.
- `text.caching().stream(...)` applies prompt caching, as `prompt` does. A
  stream used to send its body without caching: no `cache_control` for
  Anthropic and no cache for Google.
- `saveHistory` throws a `ValidationError` that names the part, for example
  `messages[1].parts[0]`, when a tool call's input is not JSON. It threw
  JSON.parse's `SyntaxError`.

- **OpenAI batch failures show the provider's error.** Waiting on an OpenAI
  batch now also reads its error file. A failed request's `cause.status` is the
  provider's error code (for example `batch_expired`), and its `cause.message`
  is the provider's error message.
- **A batch result succeeds only when the provider says it did.** A result line
  with a failure status and an empty body reads as failed, not as a success
  with empty text.
- **A batch returns one response per prompt, even when the last one has no
  result.** The list length comes from the batch's request count, so a missing
  last request keeps its slot, with `cause.code` `"missing"`.
- **Batch results are matched to prompts by request id, not by line order.**
  Providers return batch results in any order, and a failed request used to be
  dropped, so later answers moved up one place. Waiting on a batch now returns
  one response per prompt, at the prompt's index. A failed request keeps its
  slot with empty text, `state` `"failed"`, the provider's result status in
  `cause.status` (`errored`, `expired`, `canceled`, or `error`) and the provider's
  error message in `cause.message`. A request with no result has `cause.code`
  `"missing"`. Results for request ids this SDK did not assign follow in file
  order.

- **Anthropic streams report the finish reason.** It was read from the
  `message_stop` event, which never carries it, so it was always null. It is
  now read from `message_delta`.
- **Anthropic streams report input tokens.** The input count on the
  `message_delta` event was ignored, so a streamed response's input usage
  was null.
- **Parallel tool results on AWS Bedrock.** After a reply with several tool
  calls, the agent sent one user message per result, and Bedrock rejected the
  request with 400. The results now go in one user message, in call order.

## [2.2.3] — 2026-10-27

### Fixed
- `text.history(...).prompt(text)` now sends the images and files attached
  to the prompt on its last user turn, after the history. Before, they were
  dropped when a history was set.

## [2.2.2] — 2026-10-15

### Security
- Transport errors no longer include the request URL, which could contain the API key.

## [2.2.1] — 2026-10-07

### Changed
- The package ships only the compiled library and its type declarations: no source files and no source maps.
- Type declarations carry their documentation comments again.
- The error for a chat protocol on a terminal other than prompt no longer ends with an internal reference.

### Removed
- 2.1.0 and 2.2.0 are no longer available on npm. Use 2.2.1.

## [2.2.0] — 2026-10-04

### Added

- `decodeResponse(provider, chatWireShape, body)` turns a provider's chat response body into a `Response`, the same way the client reads it. `encodeResponse(provider, chatWireShape, response)` writes a `Response` back into that provider's body shape. Both are pure functions: no client, no key, no network. `encodeResponse` throws for a field it cannot write back faithfully.

### Fixed

- Middleware now runs for speech generation and transcription requests, as the new `speech_generation` and `transcription` operations, and its pre phase can veto them. For transcription it runs on the sync and async calls, not on waits or polls.
- OpenAI Responses protocol: gpt-5 and o-series models now send the output-token cap as `max_output_tokens`. They sent `max_completion_tokens`, which the Responses API rejects with HTTP 400.
- Anthropic requests no longer send `anthropic-beta: files-api-2025-04-14`. The Files API left beta, and with that header an upload returned the older response shape, without `expires_at`.

## [2.1.0] — 2026-07-20

### Added

- Every response and catalogue type is now importable from both entry points — `@aktagon/llmkit-ts` and `@aktagon/llmkit-ts/builders` — uniformly: `SpeechResponse`, `TranscriptionResponse`, `TranscriptSegment`, `VideoResponse`, `VideoData`, `ModelInfo`, and `LiveResult`. Previously some were reachable from only one of the two entry points, so a consumer importing from `/builders`, or naming a model-catalogue result (`ModelInfo` / `LiveResult`), could hit a missing export.

## [2.0.1] — 2026-07-20

### Fixed

- Internal builder state (`_model`, `_history`, and other private fields) is no longer emitted into the published type declarations, so it is not part of the public typed surface.

### Added

- `VideoResponse`, `VideoData`, and `VideoHandle` are now exported from the package root, so the result of a video generation (`client.video()…submit(…).wait()`) can be named like the other media capabilities' results.

## [2.0.0] — 2026-07-19

### Breaking

- Clean async-job API. Batch is now a single async terminal on the `text` builder — `c.text.<chain>.batch("q3", "q4")` returns a `BatchHandle` (batch is a text execution mode, parallel to `stream`), and `await handle.wait()` resolves the ordered results. The old two-terminal surface is collapsed: the blocking `c.text.batch(...)` (which resolved `Response[]`) and `c.text.submitBatch(...)` are both gone — `batch` now returns the handle. Migration: `c.text.<chain>.submitBatch(...)` → `c.text.<chain>.batch(...)`; the old blocking `await c.text.<chain>.batch(...)` → `const h = c.text.<chain>.batch(...); await h.wait()`.

### Added

- Typed telemetry error kind. The middleware `Event` carries a typed `errType` set structurally from the error, and the OTLP span's `error.type` attribute now derives from it rather than from string classification of the message. Additive.

### Fixed

- Streamed OpenAI usage is no longer `0`: the SDK opts into `stream_options.include_usage` per provider (OpenAI), so streamed calls report real input/output token counts.
- A batch with an errored or unparseable result line now returns the successful subset instead of discarding the whole batch.
- Image and file input Parts are carried through the batch request envelope.
- The `modelsList` middleware op now fires real client hooks.
- `withCapability(...)` now filters the scoped provider list.
- A malformed 2xx speech-generation body is now a typed decoding error instead of silent empty audio.
- The per-request `anthropic-beta` header is sent on batch submit, so a file-referencing batch item no longer 400s.

## [1.3.2] — 2026-07-11

### Fixed

- `providers.info("openai").browserCallable` is now `false` (was `true`). OpenAI's API host answers the CORS preflight but omits `Access-Control-Allow-Origin` on the actual response, so a browser cannot read it directly. The flag now reflects the real response, not the preflight — a browser app that reads it to decide direct-call-vs-proxy will correctly route OpenAI through a proxy. Google stays `true` (its responses carry the header). No API change.

## [1.3.1] — 2026-07-07

### Fixed

- Added a `prepare` script so the package builds `dist/` on a `github:` git install. Previously only `prepack` ran (fires on `npm publish`/`pack`, not on git installs), so a `github:aktagon/llmkit-ts` dependency resolved to a package with no build and a missing `main` entry. Lets consumers pin to a git tag without npm. No API change.

## [1.3.0] — 2026-07-06

### Added

- Inline image input on the text/prompt path. `c.text.image(mime, bytes).prompt(...)` now sends the image as the provider's native vision block on all four chat wire shapes (Anthropic, OpenAI, Google, Bedrock). Bytes-based, so it works with no filesystem. Additive (the `.image(...)` builder method previously dropped the image on this path).

## [1.2.0] — 2026-07-01

### Added

- `cachingConfig(provider)` — per-provider prompt-caching capability, re-exported from the package entry alongside `imageGenConfig`/`videoGenConfig`/`musicGenConfig`/`speechGenConfig`. Returns the provider's `CachingDef` (mode, write/read token paths, default TTL, lifecycle) or `undefined` when the provider has no caching support. Lets a consumer gate the text builder's `.caching()` on real support — it throws for a provider with no caching config (e.g. `grok`) rather than no-op'ing — instead of mirroring the capability by hand. The `CachingDef` / `CachingMode` / `CachingLifecycle` types are exported too.

## [1.1.1] — 2026-06-17

### Fixed

- Cloudflare Workers / workerd compatibility: the bundled `dist/` no longer emits an eager `createRequire(import.meta.url)` shim, which crashed at module load on workerd (where `import.meta.url` is `undefined`) and broke both `wrangler dev` and deploys for any Worker importing the package. Root cause was `bun build --target node` injecting CJS-interop for a guarded `await import("node:fs/promises")`; the build now uses `--target browser`, leaving `node:` builtins as native dynamic imports with no interop shim. Verified under both Node and Bun, and guarded by a regression test (`tests/dist_no_createrequire.test.ts`) that reads the build target and asserts the output is free of the shim.

## [1.1.0] — 2026-06-09

### Added

- Video generation — `c.video.model(id).submit(prompt)` returns a `VideoHandle` immediately; `handle.wait()` polls until the job finishes and returns `VideoResponse { videos: VideoData[], usage, finishReason, finishMessage }`. Each `VideoData` carries `url`, `mimeType`, and `durationSeconds`. One provider so far: xAI Grok Imagine (`grok-imagine-video`), which delivers a temporary hosted URL — download it yourself.
- Music generation — `c.music.model(id).generate(prompt)` produces audio from a text prompt, with an optional `.lyrics(...)` chain method for models that support vocals. Returns `MusicResponse { audio: AudioData[], text, usage }` with decoded audio bytes. Three providers: Vertex Lyria 2 (`lyria-002`, instrumental WAV), Google Lyria 3 (`lyria-3-pro-preview` / `lyria-3-clip-preview`, MP3 with lyrics), and MiniMax (`music-2.6`). Instrumental-only models reject lyrics before the request is sent.
- `Response.finishReason` and `Response.finishMessage` — provider stop signal + free-text explanation passed through verbatim on `c.text.prompt()`, `c.agent.prompt()`, `c.text.batch()`, and `c.text.stream()` (the latter via the trailing `TextStream.response()?.finishReason`). Examples: Anthropic `stop_reason`, OpenAI `choices[0].finish_reason`, Google `candidates[0].finishReason`. Optional fields (`?: string`); empty when the provider response carries no signal. Streaming uses an `event_name:json.path` locator — Anthropic captures from the `message_stop` event body; OpenAI/Grok/Google use last-non-empty-wins on the data frames; Google additionally filters `FINISH_REASON_UNSPECIFIED`. Bedrock Converse streaming is not yet wired.
- `ImageResponse.finishReason` and `ImageResponse.finishMessage` — same shape on `c.image.generate()`. Google populates both (including the user-facing `IMAGE_OTHER` / `SAFETY` / `MAX_TOKENS` reasons that previously vanished into "no image returned"); Vertex Imagen surfaces `predictions[0].raiFilteredReason` as `finishReason`; OpenAI Images API and xAI Grok have no equivalent fields and leave them undefined. Callers can now render a useful message when `images.length === 0` instead of synthesizing one.

## [1.0.0] — 2026-05-09

### Packaging

- Bundled `dist/` build output (`bun build` → ESM, code-split, with sourcemaps). The package resolves under plain `node` (Node ≥18 ESM), Cloudflare Workers, Deno (with `--allow-net`), and any modern bundler — not just Bun. The `dist/llmkit.js` and `dist/builders/index.js` entry points are auto-generated on `bun run build` and on `npm pack` via the `prepack` hook.
- `package.json` `exports` map multi-targets: `types` resolves to the `.ts` source (Bun, Vite, Next.js, esbuild, modern bundlers consume the source directly for type info), `import` resolves to `dist/.js` (compiled output for runtimes that can't load `.ts`).
- `engines.node = ">=18"` declared alongside `engines.bun`.
- `@aktagon/llmkit-ts/builders` is the explicit subpackage entry. The main entry also re-exports the typed-builder factories so `import { anthropic } from "@aktagon/llmkit-ts"` works for the common case.
- `.d.ts` declaration files are not yet shipped — types come from the bundled `.ts` source. NodeNext-strict TypeScript consumers (rare; require explicit file extensions) need `allowImportingTsExtensions: true` or to wait for a follow-up patch with a `tsc --emitDeclarationOnly` step. Tracked as a 1.0.x follow-up.

### Breaking

- Legacy free-function layer removed from the public API. `prompt`, `promptStream`, `generateImage`, `uploadFile`, `promptBatch`, `submitBatch`, `waitBatch`, `Agent` (class), and the `text()` / `image()` Part constructors are no longer re-exported from `llmkit.ts`. Use the typed builder via `import { newClient } from "@aktagon/llmkit-ts/builders"`:
  - `c.text.system(...).prompt(msg)` — replaces `prompt`.
  - `c.text.<chain>.stream(msg)` — replaces `promptStream`; returns `AsyncIterable<string>` (iterate with `for await ... of`). Final usage stats are not yet surfaced through the iterator (carried forward).
  - `c.image.model(id).<chain>.generate(msg)` — replaces `generateImage`.
  - `c.upload.bytes(b).filename(n).run()` — replaces `uploadFile`.
  - `c.text.<chain>.batch(...prompts)` / `.submitBatch(...prompts).wait()` — replaces the batch trio.
  - `c.agent.<chain>.prompt(msg)` / `c.agent.reset()` — replaces the `Agent` class.
- `Part`-construction Part literals (`{ text: "..." }`, `{ image: { mimeType, bytes } }`) are the canonical construction path now that `text()` / `image()` are gone. The typed-builder accumulators (`c.text.text(s)`, `c.image.image(m, b)`) are the user-facing API.

### Added

- Chain-field propagation lint integrated into `make check`. Catches silent-drop bugs across all four SDKs.
- All eight sampling/decoding chain methods (`topP`, `topK`, `frequencyPenalty`, `presencePenalty`, `seed`, `stopSequences`, `thinkingBudget`, `reasoningEffort`) now thread through to the wire body. They had been silently dropping since plan-016 phase 2b.
- `Agent.maxToolIterations(n)` chain method exposes the tool-loop depth cap (default 10) on the typed builder.
- `Upload.path()` is now wired in addition to `bytes()`. Reads via `Bun.file()` under Bun, otherwise dynamic-imports `node:fs/promises`. Edge runtimes without a filesystem (Cloudflare Workers, Deno without `--allow-read`, browsers) get a clear error directing them to `bytes()`.
- `TextStream` trailing-handle class. Iterate via `for await ... of stream` to consume chunks; `stream.response()` returns the accumulated `Response` (text + token counts) once iteration ends, and `stream.error()` exposes any terminal error. Implements `AsyncIterable<string>` so existing `for await ... of` loops keep working.

### Changed

- **Breaking**: `c.text.stream(msg)` now returns `TextStream` instead of `AsyncIterable<string>`. The class still implements `AsyncIterable<string>` so existing iteration code is source-compatible; the type signature changed because the new accessors (`response()`, `error()`) are not part of `AsyncIterable`.

### Removed

- `caching()` chain method on the `Image` builder. The legacy `generateImage` runtime never accepted a caching option, so the chain method had been a silent no-op.

## [0.3.0] — 2026-05-08

### Breaking

- `ImageRequest.referenceImages` (and the `ImageInput` type) is removed. Use `parts: Part[]` instead, with the `text(...)` and `image(...)` exports. Migration: `{ prompt: "X", referenceImages: [{ mimeType: m, bytes: b }] }` becomes `{ parts: [text("X"), image(m, b)] }`. Pure text-to-image callers using only `prompt: "X"` are unaffected.
- `ImageRequest` now requires exactly one of `prompt` or `parts` to be set (XOR). Both empty or both set throws `ValidationError`.
- Multi-reference compositional generation now works by ordering the parts array (e.g., `[text("Person:"), image(mime, refA), text("Outfit:"), image(mime, refB), text("Generate ...")]`) — the wire shape preserves caller-controlled ordering.

### Added

- `Part`, `MediaRef` exports and `text(s)` / `image(mime, bytes)` constructors. Discriminated union: `type Part = { text: string } | { image: MediaRef }`.

## [0.2.0] — 2026-05-06

### Added

- `generateImage(provider, request, options?)` — text-to-image and edit/composition with reference images. Supports Google Nano Banana 2 (`gemini-3.1-flash-image-preview`) and Pro (`gemini-3-pro-image-preview`).
- `ImageRequest`, `ImageResponse`, `ImageData`, `ImageInput`, `ImageOptions` types.
- Pre-flight whitelist validation: rejects unsupported aspect ratios, image sizes, and reference-image counts before any HTTP call.
- Middleware fires around image generation (`op: "image_generation"`); pre-phase can veto.
- README: `GenerateImage` section with per-model whitelist table.

### Tooling

- 9 new unit tests in `tests/image.test.ts`. Total: 46 tests, all green under Bun.

## [0.1.0] — 2026-05-06

First public release. Feature parity with the Go SDK.

### Added

- `prompt(provider, request, options?)` — one-shot LLM request.
- `promptStream(provider, request, onChunk, options?)` — SSE streaming with both Anthropic-style typed events and OpenAI/Google data-only frames.
- `Agent` class with `setSystem`, `addTool`, `chat`, `reset` — multi-turn conversations with function calling. Tool dispatch covers Anthropic `tool_use`, OpenAI `tool_calls`, Google `functionCall`, and Bedrock Converse `toolUse`.
- `uploadFile(provider, data, name, options?)` — multipart file upload.
- `promptBatch` / `submitBatch` / `waitBatch` — batch lifecycle covering both inline-requests (Anthropic) and file-reference (OpenAI two-hop) flows.
- Three caching modes: automatic (OpenAI), explicit (Anthropic `cache_control`), and resource (Google `cachedContents` pre-flight + reference).
- All four `SystemPlacement` modes: `TopLevelField` (Anthropic), `MessageInArray` (OpenAI-compatible), `SiblingObject` (Google `system_instruction`), Bedrock Converse.
- Bedrock SigV4 signing via Web Crypto — runs in Bun, Node 19+, Deno, Cloudflare Workers, browsers.
- Middleware runtime wiring at seven sites (`prompt`, `promptStream`, `Agent` LLM call, `Agent` tool execution, `uploadFile`, `submitBatch`, Google `applyResource` cache create) with pre-veto + post-observation contract.
- 27 provider configs across 4 API shapes — all generated.
- `{model}` and `{region}` URL templating.
- Dotted-path option overrides (e.g. Anthropic `thinking.budget_tokens` with sibling `type: "enabled"`) correctly nested via `setNestedField` + `extraFieldsJson` merge.

### Tooling

- 37 unit tests against `Bun.serve` mock servers.
- `bun run typecheck` clean under TypeScript strict mode.
