// A queued validation may outlive both its bearer and the user who started
// it. Bind it to the actor, independently of configuration and token updates.
let scope = new AbortController();

export function hostedValidationScope(): AbortSignal {
  return scope.signal;
}

export function invalidateHostedValidations() {
  const previous = scope;
  scope = new AbortController();
  previous.abort(new DOMException("Server check cancelled", "AbortError"));
}
