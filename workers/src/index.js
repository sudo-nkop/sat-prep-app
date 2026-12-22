// Worker entry point. Keep this file to the default export only: workerd treats every
// named export of the main module as an entrypoint and refuses to start on anything else.
import { handleFetch } from './api.js';

export default { fetch: handleFetch };
