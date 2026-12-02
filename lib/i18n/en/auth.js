export default {
  chatgpt: {
    registrationNotFile: 'The ChatGPT registration file is not a regular file.',
    registrationInvalid: 'The ChatGPT registration data is invalid.',
    signInIncomplete: 'ChatGPT sign-in was not completed. Authorize again.',
    callbackInvalid: 'Invalid ChatGPT sign-in callback.',
    timeout: 'Timed out waiting for ChatGPT authorization in the browser.',
    verifyFailed: 'Could not verify the ChatGPT sign-in credentials.',
    unreachable: 'Could not connect to the ChatGPT sign-in service.',
    noCredential: 'ChatGPT did not return valid sign-in credentials. Try again.',
    notEntitled: 'This ChatGPT account is not authorized to use subscription quota.',
  },
  callback: {
    htmlLang: 'en',
    authorized: 'ChatGPT authorized',
    notAuthorized: 'Authorization incomplete',
    footer: 'You can close this page and return to the terminal running <code>aipart</code>',
    mismatchTitle: 'Sign-in request mismatch',
    mismatchDetail:
      'This link does not belong to the current sign-in. Return to the terminal and start again.',
    incompleteTitle: 'Sign-in not completed',
    incompleteDetail:
      'The browser did not finish authorization. Return to the terminal to try again.',
    invalidTitle: 'Invalid sign-in callback',
    invalidDetail:
      'The authorization data is incomplete. Return to the terminal and sign in again.',
    successTitle: 'Signed in',
    successDetail: 'aipart is loading the models available to this account.',
  },
  vault: {
    keyFileInvalid: 'The local sign-in key file has the wrong format or permissions.',
    homeInsideProject:
      'The sign-in key folder must be outside the project. Change AIPART_HOME.',
    keyNotFile: 'The local sign-in key must be a regular file.',
    recordCorrupt: 'The sign-in record could not be decrypted or is corrupted. Sign in again.',
  },
};
