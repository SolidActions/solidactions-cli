import chalk from 'chalk';
import { resolveConfig, DEFAULT_HOST } from '../utils/config';
import { displayHost } from '../utils/host-display';
import { ScopedLoginError, keyLinkUrl } from '../utils/scoped-login';

export function keyLink(options: { areas?: string; allowWorkspaces?: string; expires?: string; name?: string }): void {
    let url: string;
    try {
        const host = displayHost((resolveConfig()?.config.host || DEFAULT_HOST).replace(/\/+$/, ''));
        url = keyLinkUrl(host, options);
    } catch (error) {
        if (error instanceof ScopedLoginError) {
            console.error(chalk.red(`error: ${error.message}`));
            process.exit(1);
        }
        throw error;
    }
    console.log(url);
    console.error(chalk.gray(
        'Open the link, check what is ticked, and create the key. It is shown once; give it to `solidactions login --api-key` or `--stdin`.',
    ));
}
