import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { connectMongoDB } from "@/lib/mongodb";
import User from "@/models/user";
import { RATE_LIMITS, clearRateLimit, clientIp, consumeRateLimit, isRateLimited } from "@/lib/rateLimit";
import { hashToken } from "@/lib/tokens";
import { recordAudit } from "@/lib/audit";
import { maskTypedEmail } from "@/lib/auditMeta";
import { auditLoginRefused } from "@/lib/loginBlockedAudit";

/** Shown by the login page when a caller has to wait before trying again. */
export const TOO_MANY_LOGIN_ATTEMPTS = "TooManyAttempts";
/** Shown by the login page when an admin has suspended the account. */
export const ACCOUNT_SUSPENDED = "AccountSuspended";

type UserRole = "user" | "admin";

interface ExtendedUser {
  id: string;
  _id: string;
  name: string;
  email: string;
  role: UserRole;
  bank?: string;
  bankAccountNumber?: string;
  promptPayPhone?: string;
}

interface ExtendedToken {
  id?: string;
  _id?: string;
  name?: string;
  email?: string;
  role?: UserRole;
  bank?: string;
  bankAccountNumber?: string;
  promptPayPhone?: string;
  /** When this session signed in (ms), to compare with a password change. */
  authTime?: number;
  [key: string]: unknown;
}

/** How long after a password change the changing tab may keep its session. */
const PASSWORD_CHANGE_GRACE_MS = 2 * 60 * 1000;

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: "credentials",
      credentials: {
        username: { label: "Email", type: "text" },
        password: { label: "Password", type: "password" },
      },
      authorize: async (credentials, req): Promise<ExtendedUser | null> => {
        if (!credentials) return null;

        const { username, password } = credentials;

        // A JSON body can carry objects here; an object would reach the query
        // as a MongoDB operator ({ $ne: "" }) and match an arbitrary user.
        if (typeof username !== "string" || typeof password !== "string") return null;
        if (!username || !password) return null;

        const email = username.trim().toLowerCase();

        // Wrong passwords are counted per account and per caller. Past the
        // limit nobody is checked at all until the window ends, so a password
        // cannot be guessed by trying thousands.
        const emailKey = `login:email:${email}`;
        const ip = clientIp(req?.headers as Record<string, unknown> | undefined);
        const ipKey = `login:ip:${ip}`;
        // Per account, every attempt is counted before the password is checked,
        // so tries sent all at once cannot slip past the limit; a success clears
        // it. Per address only wrong passwords count: many people behind one
        // campus network sign in from the same address.
        if (await isRateLimited(ipKey, RATE_LIMITS.loginPerIp)) {
          await auditLoginRefused(email, ip);
          throw new Error(TOO_MANY_LOGIN_ATTEMPTS);
        }
        const byEmail = await consumeRateLimit(emailKey, RATE_LIMITS.loginPerEmail);
        if (!byEmail.allowed) {
          await auditLoginRefused(email);
          throw new Error(TOO_MANY_LOGIN_ATTEMPTS);
        }

        // A wrong password is recorded against the account it was for; an
        // address that matches no account is kept only in part (it may be a
        // password typed into the wrong field).
        const failed = async (reason: "no account" | "wrong password", userId?: string) => {
          await consumeRateLimit(ipKey, RATE_LIMITS.loginPerIp);
          await recordAudit({
            actor: { kind: "system" },
            action: "LOGIN_FAILED",
            targetType: "user",
            targetId: userId ?? null,
            meta: { email: userId ? email : maskTypedEmail(email), reason },
          });
          return null;
        };

        try {
          await connectMongoDB();

          const user = await User.findOne({ email, deletedAt: null });
          if (!user) return failed("no account");

          const isMatch = await bcrypt.compare(password, user.password);
          if (!isMatch) return failed("wrong password", user._id.toString());

          // A suspended account is refused even with the right password, and
          // that does not count as a guess.
          if (user.disabledAt) {
            await recordAudit({
              actor: { kind: "user", id: user._id.toString(), email: user.email },
              action: "LOGIN_BLOCKED",
              targetType: "user",
              targetId: user._id.toString(),
              meta: { reason: "suspended" },
            });
            throw new Error(ACCOUNT_SUSPENDED);
          }

          await clearRateLimit(emailKey);
          await recordAudit({
            actor: { kind: "user", id: user._id.toString(), email: user.email },
            action: "LOGIN",
            targetType: "user",
            targetId: user._id.toString(),
          });

          const role: UserRole = user.role === "admin" ? "admin" : "user";

          return {
            id: user._id.toString(),
            _id: user._id.toString(),
            name: user.name,
            email: user.email,
            role,
            bank: user.bank,
            bankAccountNumber: user.bankAccountNumber,
            promptPayPhone: user.promptPayPhone,
          };
        } catch (err) {
          // A suspended account has its own message on the login page.
          if (err instanceof Error && err.message === ACCOUNT_SUSPENDED) throw err;
          console.error("❌ Auth error:", err);
          return null;
        }
      },
    }),
  ],

  session: {
    strategy: "jwt",
    maxAge: 30 * 60 , // 30 นาที
  },
  jwt: {
    maxAge: 30 * 60, // 30 นาที
  },
  secret: process.env.NEXTAUTH_SECRET,
  pages: { signIn: "/login" },

  callbacks: {
    async jwt({ token, user, trigger, session }) {
      const customToken = token as ExtendedToken;

      if (user) {
        const u = user as ExtendedUser;
        customToken.id = u.id;
        customToken._id = u._id;
        customToken.name = u.name;
        customToken.email = u.email;
        customToken.role = u.role;
        customToken.bank = u.bank;
        customToken.bankAccountNumber = u.bankAccountNumber;
        customToken.promptPayPhone = u.promptPayPhone;
        customToken.authTime = Date.now();
        return customToken;
      }

      // Every later read looks at the account again: a session started before
      // the password last changed ends (a throw here signs it out), and a
      // changed name or bank shows without signing in again.
      if (!customToken.id) return customToken;
      type AccountRow = {
        name?: string;
        role?: string;
        bank?: string;
        bankAccountNumber?: string;
        promptPayPhone?: string;
        passwordChangedAt?: Date | null;
        passwordChangeKeyHash?: string | null;
        disabledAt?: Date | null;
        deletedAt?: Date | null;
        sessionsRevokedAt?: Date | null;
      };
      let account: AccountRow | null;
      try {
        await connectMongoDB();
        account = await User.findById(customToken.id)
          .select("name role bank bankAccountNumber promptPayPhone passwordChangedAt passwordChangeKeyHash disabledAt deletedAt sessionsRevokedAt")
          .lean<AccountRow | null>();
      } catch (error) {
        // The database is out of reach for a moment: keep the session as it
        // is rather than signing everyone out.
        console.error("Session check could not read the account:", error);
        return customToken;
      }
      if (!account || account.deletedAt) throw new Error("Account no longer exists");
      if (account.disabledAt) throw new Error("Account suspended");

      const changedAt = account.passwordChangedAt ? new Date(account.passwordChangedAt).getTime() : 0;
      const revokedAt = account.sessionsRevokedAt ? new Date(account.sessionsRevokedAt).getTime() : 0;
      const startedAt =
        typeof customToken.authTime === "number"
          ? customToken.authTime
          : typeof token.iat === "number"
            ? token.iat * 1000
            : 0;

      // The tab that just changed the password, or that signed out every
      // other device, stays signed in by showing the one-time key that action
      // answered with. Another session holding only its cookie does not have
      // that key, so it is signed out like the rest. (An admin's sign-out
      // clears the key, so it cannot be used against an admin's decision.)
      const offeredKey = (session as { passwordChangeKey?: unknown } | undefined)?.passwordChangeKey;
      const keyIssuedAt = Math.max(changedAt, revokedAt);
      const keepAfterChange =
        trigger === "update" &&
        typeof offeredKey === "string" &&
        !!account.passwordChangeKeyHash &&
        hashToken(offeredKey) === account.passwordChangeKeyHash &&
        keyIssuedAt > 0 &&
        Date.now() - keyIssuedAt < PASSWORD_CHANGE_GRACE_MS;
      if (keepAfterChange) {
        customToken.authTime = Date.now();
        await User.updateOne({ _id: customToken.id }, { $set: { passwordChangeKeyHash: null } });
      } else if (changedAt > startedAt || revokedAt > startedAt) {
        throw new Error("Password changed since this session started");
      }

      customToken.name = account.name ?? customToken.name;
      customToken.role = account.role === "admin" ? "admin" : "user";
      customToken.bank = account.bank;
      customToken.bankAccountNumber = account.bankAccountNumber;
      customToken.promptPayPhone = account.promptPayPhone;
      return customToken;
    },

    async session({ session, token }) {
      const customToken = token as ExtendedToken;

      if (session.user) {
        session.user.id = String(customToken.id ?? "");
        session.user._id = customToken._id
          ? String(customToken._id)
          : undefined;
        session.user.name =
          session.user.name ??
          (customToken.name ? String(customToken.name) : undefined);
        session.user.email =
          session.user.email ??
          (customToken.email ? String(customToken.email) : undefined);

        session.user.role = customToken.role === "admin" ? "admin" : "user";
        session.user.bank = customToken.bank;
        session.user.bankAccountNumber = customToken.bankAccountNumber;
        session.user.promptPayPhone = customToken.promptPayPhone;
      }

      return session;
    },
  },
};
