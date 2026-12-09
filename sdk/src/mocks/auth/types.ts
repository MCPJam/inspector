/**
 * A mock's `auth` section as an author writes it: how the mock asks for
 * sign-in, its scopes, which tools need which, how clients register, how long
 * tokens last and which faults are on. `MockAuthSection` documents each field;
 * `readMockAuth` fills in the defaults.
 */
import type { MockAuthFaultId } from "./faults.js";
import type { MockAuthSection } from "./read-auth.js";

export type MockAuth = Omit<MockAuthSection, "faults"> & {
  faults?: MockAuthFaultId[];
};
