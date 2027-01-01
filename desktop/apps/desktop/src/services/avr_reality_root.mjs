import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

// Standalone source checkouts keep the extraction scripts and AVR packages
// in the desktop SDK, separate from the tested frontend.
const sdk = process.env.CK_AVR_REALITY_ROOT;
export const avrRealityRoot = sdk
  ? pathToFileURL(resolve(sdk) + sep)
  : new URL('../../../../', import.meta.url);
