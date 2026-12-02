export default {
  client: {
    chooseAgent: 'Choose {agents}',
    cannotStart:
      'Could not start {name}. Make sure it is installed and runs from your terminal.',
    usesApiKey: 'This option uses an API key.',
    signInInterrupted: 'Sign-in was interrupted. Finish signing in, then try again.',
  },
  api: {
    invalidBase: '{env} is not a valid API URL',
    insecureBase: '{env} must use HTTPS. HTTP is allowed only for loopback addresses',
    keyInvalid: 'Invalid API key format',
    openaiKeyMissing: 'Sign in with ChatGPT or set OPENAI_API_KEY.',
    keyMissing: 'Set {env} or enter an API key from the menu.',
    timeout: '{provider} request timed out. You can switch tools and continue.',
    openaiUnreachable: 'Could not reach the OpenAI API. Check your network.',
    unreachable: 'Could not connect to the {provider} API. Check your network and {env}.',
    chatgptExpired:
      'Your ChatGPT sign-in has expired or lacks subscription access. Sign in again.',
    denied: '{provider} API denied access. Check your API key and project permissions.',
    rateLimited: '{provider} API is rate limited or out of quota.',
    modelUnsupported: '{provider} API does not support the selected model. Choose another model.',
    httpFailed: '{provider} API request failed (HTTP {status}).',
    chatgptCatalogMissing: 'OpenAI did not return a ChatGPT model list.',
    catalogMissing: 'The provider did not return a model list.',
    badToolArgs: 'Could not parse the tool arguments from the model. Try again.',
    noModel: 'The API returned no available models. Specify one with --model.',
    noText: '{provider} API returned no readable text.',
  },
  stream: {
    noBody: 'OpenAI returned no readable response.',
    badEvent: 'OpenAI returned a response event that could not be parsed.',
    quota: 'Your ChatGPT subscription quota cannot cover this request.',
    modelUnavailable:
      'Your ChatGPT account cannot use the selected model. Choose another one.',
    endedEarly: 'OpenAI ended the request early. Try again.',
    interrupted: 'The OpenAI response was cut off before it finished. Try again.',
    timeout: 'OpenAI request timed out. Try again or switch tools.',
  },
  claude: {
    keyMissing:
      'The Claude API key is no longer valid. Enter it again under "Change Claude Code connection".',
    keyInvalid: 'Invalid Claude API key format.',
    officialKeyOnly: 'The official endpoint uses an Anthropic API key.',
    invalidBase: 'Enter a valid Claude gateway URL.',
    insecureBase:
      'Use an HTTPS gateway URL (HTTP only for loopback). The URL should contain only a host and path.',
    invalidAuth: 'Invalid Claude authentication method.',
    connectTimeout:
      'Connecting to the Claude service timed out. Check your network or proxy and try again.',
    dnsFailed: 'Could not resolve the Claude gateway URL. Check DNS or your proxy.',
    gatewayUnreachable:
      'Could not connect to the Claude service. Check the gateway URL, network, and proxy settings.',
    listDenied:
      'The Claude service denied access. Check your API key and authentication method.',
    noModelList:
      'This Claude service does not provide a model list. You can enter a model ID manually.',
    listFailed: 'Claude model list request failed (HTTP {status}).',
    listUnreadable:
      'The Claude service returned an unreadable model list. You can enter a model ID manually.',
    noModel:
      'The Claude service returned no available models. Enter a model ID manually.',
    timeout: 'The Claude service timed out. You can try again.',
    unreachable:
      'Could not connect to the Claude service. Check the gateway URL, network, and proxy settings.',
    credentialDisabled:
      'The Claude gateway reports that the credential is disabled. Enable or replace it on the gateway.',
    keyRejected: 'The Claude service rejected your API key. Check it and enter it again.',
    forbidden: 'The Claude service denied access. Check your API key permissions.',
    rateLimited: 'The Claude service is rate limited or out of quota.',
    modelUnsupported:
      'The Claude service does not support the selected model. Choose another model.',
    httpFailed: 'Claude service request failed (HTTP {status}).',
    httpFailedWith: 'Claude service request failed (HTTP {status}): {message}',
  },
  headless: {
    credentialRejected:
      'Claude Code rejected the current credentials. Sign in again or use an API key.',
    notSignedIn:
      'Claude Code is not signed in. Sign in first, or use a gateway URL and API key.',
    modelUnavailable: 'Claude Code cannot use the selected model.',
    rateLimited: 'Claude Code is rate limited or out of quota.',
    failed: 'Claude Code did not finish the task.',
    failedWith: 'Claude Code did not finish the task: {detail}',
    notInstalled:
      'The claude command was not found. Install Claude Code, or use a gateway URL and API key.',
  },
};
