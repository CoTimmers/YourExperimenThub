// Command-line entry for operators (OPERATIONS.md "Administrators"): the only
// way to make an account a platform administrator, or to stop it being one —
// the web app never grants the role. Run inside the API image:
//
//   docker compose exec -T api node dist/cli/admin.js grant <email>
//     the account (researcher or participant: it keeps its type) gets the
//     "Administration" pages at its next page load;
//   docker compose exec -T api node dist/cli/admin.js revoke <email>
//     takes the role away at once (every request re-reads it);
//   docker compose exec -T api node dist/cli/admin.js list
//     prints the administrators: id, email, handle, account type, suspended.
//
// Exit status: 0 done (or nothing to change), 1 error, 2 usage, 3 no such
// account (or it is being deleted).

import { prisma } from '../lib/prisma.js';
import { listAdministrators, setAdministrator } from '../modules/admin/accounts.js';

const USAGE = 'Usage: admin.js grant <email> | admin.js revoke <email> | admin.js list';

async function main(argv: string[]): Promise<number> {
  const [command, email, ...rest] = argv;
  if (command === 'list' && email === undefined) {
    const admins = await listAdministrators();
    for (const admin of admins) {
      console.log([admin.id, admin.email, `@${admin.handle}`, admin.accountType, admin.suspendedAt ? 'suspended' : 'active'].join('\t'));
    }
    console.log(`admin: ${admins.length} administrator${admins.length === 1 ? '' : 's'}`);
    return 0;
  }
  if ((command !== 'grant' && command !== 'revoke') || !email || rest.length > 0) {
    console.error(USAGE);
    return 2;
  }
  const outcome = await setAdministrator(email, command === 'grant');
  if (outcome === 'missing') {
    console.error('admin: no account with this email address (or it is being deleted); nothing was changed');
    return 3;
  }
  if (outcome === 'unchanged') {
    console.log(`admin: nothing to change (the account ${command === 'grant' ? 'is already' : 'is not'} an administrator)`);
    return 0;
  }
  console.log(outcome === 'granted'
    ? 'admin: granted (the account sees "Administration" in its account menu after its next page load)'
    : 'admin: revoked (effective immediately)');
  if (outcome === 'revoked' && (await listAdministrators()).every((admin) => admin.suspendedAt)) {
    console.log('admin: note: no active administrator is left on this platform');
  }
  return 0;
}

main(process.argv.slice(2))
  .then(async (status) => {
    await prisma.$disconnect();
    process.exit(status);
  })
  .catch(async (error: unknown) => {
    console.error(`admin: ${error instanceof Error ? error.message : String(error)}`);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
  });
