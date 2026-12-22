/**
 * True in the friends' beta (VITE_BETA=1, set with the Rust `beta` feature by `npm run beta:build`).
 * There the paid Cloud, sign-in and billing screens are replaced by "Cloud arrives after the beta".
 */
declare const __BETA__: boolean

/**
 * True in development and in test builds made with VITE_TEST_SERVICE=1: it shows "Connect to local
 * test service" on Cloud & devices. Builds meant for people leave it out.
 */
declare const __TEST_SERVICE__: boolean

/**
 * The Cloud address this build uses, set when it is built (VITE_CLOUD_ENDPOINT; a development run reads it
 * when it starts). It is never shown or asked for; while it is empty the app offers no Cloud sign-in.
 */
declare const __CLOUD_ENDPOINT__: string
