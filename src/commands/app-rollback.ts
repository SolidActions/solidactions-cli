import axios from 'axios';
import chalk from 'chalk';
import { getApiHeaders, requireConfigWithWorkspace } from '../utils/api';
import { appFilesFailure, appFilesUrl } from '../utils/app-files';
import { err, out } from '../utils/output';

export async function appRollback(project: string, releaseId: string | undefined): Promise<void> {
    const config = await requireConfigWithWorkspace();

    try {
        const { data } = await axios.post(
            `${appFilesUrl(config, project)}/rollback`,
            { release_id: releaseId ?? null },
            { headers: getApiHeaders(config, 'application/json') },
        );
        out(`${project} now shows release ${data?.release_id}.`);
        if (typeof data?.message === 'string') out(data.message);
    } catch (error: any) {
        err(`error: ${appFilesFailure(config, error)}`, chalk.red);
        process.exit(1);
    }
}
