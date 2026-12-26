// The board's Workstreams tab: one group per project, each workstream a row with its repos and its
// state in a few tags; "+ new" on a group makes another in that project.
import { type SetupContext, followRow } from '../crew/common.js';
import { countOf } from '../count.js';
import type { CrewProject, CrewWorkstream } from '../crew/types.js';
import {
	describeRepos,
	describeWorkstreamTags,
	groupByProject,
	readWorkstreamName,
} from '../crew/workstreams.js';

interface WorkstreamsTableProps {
	ctx: SetupContext;
	workstreams: CrewWorkstream[];
	projects: CrewProject[];
}

export const WorkstreamsTable = ({ ctx, workstreams, projects }: WorkstreamsTableProps) => (
	<div className="matrix-wrap">
		<table className="matrix workstreams">
			<colgroup>
				<col className="c-name" />
				<col className="c-members" />
				<col className="c-tags" />
			</colgroup>
			<thead>
				<tr>
					<th>Workstream</th>
					<th>Repos</th>
					<th>State</th>
				</tr>
			</thead>
			{groupByProject(workstreams).map((group) => (
				<tbody key={group.project} data-project={group.project}>
					<tr className="grp">
						<th scope="rowgroup" colSpan={2}>
							<b>{group.project}</b>
							<span className="m">{countOf(group.rows.length, 'workstream')}</span>
						</th>
						<td className="grp-add">
							<button
								type="button"
								className="btn sm ghost"
								aria-label={`New workstream in ${group.project}`}
								onClick={() => ctx.go({ page: 'workstream-new', project: group.project })}
							>
								+ new
							</button>
						</td>
					</tr>
					{group.rows.map((row) => {
						const repos = describeRepos(row);
						const tags = describeWorkstreamTags(row, projects);
						const name = readWorkstreamName(row);

						return (
							<tr
								key={row.ref}
								className="row-link"
								data-workstream={row.ref}
								onClick={followRow(() => ctx.go({ page: 'workstream', ref: row.ref }))}
							>
								<td>
									<button
										type="button"
										className="rowname"
										title={row.ref}
										onClick={() => ctx.go({ page: 'workstream', ref: row.ref })}
									>
										<b>{name}</b>
									</button>
								</td>
								<td className="m" title={repos}>
									{repos}
								</td>
								<td>
									<span className="tags">
										{tags.map((tag) => (
											<span key={tag.text} className={`tag ${tag.tone}`} title={tag.text}>
												{tag.text}
											</span>
										))}
									</span>
								</td>
							</tr>
						);
					})}
				</tbody>
			))}
		</table>
	</div>
);
