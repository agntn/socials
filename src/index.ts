export { version } from "./version.ts";
export { readTelegramExport } from "./telegram.ts";
export type { TelegramMessage, TelegramSelection } from "./telegram.ts";
export { getAccount, getAccountPosts, getPost, getThread, searchPosts } from "./core/operations.ts";
export type { RouteOptions, SearchOptions } from "./core/operations.ts";
export { create, describeProvider, listProviders, providers, register } from "./core/registry.ts";
export { candidates, run } from "./core/resolve.ts";
export type { Route } from "./core/resolve.ts";
export { isPlatform, parseAccountRef, parsePostRef, parseThreadRef } from "./core/refs.ts";
export { OPERATIONS, Provider } from "./core/provider.ts";
export type { ProviderConstructor, ProviderEntry, ProviderMeta } from "./core/provider.ts";
export {
  AuthError,
  HTTPError,
  InvalidReferenceError,
  NotFoundError,
  ProvidersFailedError,
  RateLimitError,
  ResponseError,
  SearchUnavailableError,
  SocialsError,
  UnknownProviderError,
  UnsupportedOperationError,
} from "./core/errors.ts";
export type { FailureDetails, ProviderAttempt } from "./core/errors.ts";
export { capabilities, platforms } from "./core/types.ts";
export type {
  Account,
  AccountPostsOptions,
  AccountRef,
  PageOptions,
  Platform,
  Post,
  PostAuthor,
  PostMedia,
  PostPage,
  PostRef,
  ProviderCapabilities,
  ProviderCapability,
  ProviderConfig,
  Quota,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "./core/types.ts";
