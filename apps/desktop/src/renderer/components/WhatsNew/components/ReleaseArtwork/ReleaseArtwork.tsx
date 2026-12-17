import { useId } from "react";

/** Bundled feature illustrations stay sharp at every Windows display scale. */
export function ReleaseArtwork({
	title,
	computers = false,
}: {
	title: string;
	computers?: boolean;
}) {
	const id = useId().replaceAll(":", "");
	const mobile = /mobile|phone|photos|directing|themes|saved work/i.test(title);
	const browser = /browser|preview/i.test(title);
	const code = /code|model|effort/i.test(title);
	return (
		<div className="release-art">
			<svg
				viewBox="0 0 400 180"
				role="img"
				aria-label={`${title} — feature illustration`}
			>
				<defs>
					<radialGradient id={id}>
						<stop stopColor="#bd93f9" stopOpacity=".2" />
						<stop offset="1" stopColor="#bd93f9" stopOpacity="0" />
					</radialGradient>
				</defs>
				<rect width="400" height="180" fill="#1b1c28" />
				<ellipse cx="205" cy="85" rx="220" ry="150" fill={`url(#${id})`} />
				{computers ? (
					<>
						<defs>
							<g id={`${id}-session`}>
								<rect width="144" height="86" rx="5" fill="#292b3a" />
								<path d="M0 16h144M33 16v70" stroke="#454759" />
								<circle cx="9" cy="8" r="2" fill="#54e993" />
								<path
									d="M17 8h33"
									stroke="#aaaabb"
									strokeLinecap="round"
									strokeWidth="2.5"
								/>
								<rect
									x="5"
									y="23"
									width="23"
									height="8"
									rx="3"
									fill="#ff79c6"
									opacity=".24"
								/>
								<path
									d="M10 27h13"
									stroke="#ff92cf"
									strokeWidth="2"
									strokeLinecap="round"
								/>
								<path
									d="M10 38h13m-13 10h9"
									stroke="#676981"
									strokeWidth="2"
									strokeLinecap="round"
								/>
								<rect
									x="82"
									y="23"
									width="53"
									height="12"
									rx="6"
									fill="#555771"
								/>
								<path
									d="M91 29h35M45 45h73M45 52h52"
									stroke="#d7d7e3"
									strokeWidth="2.4"
									strokeLinecap="round"
								/>
								<rect
									x="43"
									y="63"
									width="92"
									height="16"
									rx="6"
									fill="#333544"
									stroke="#ff79c6"
									strokeOpacity=".75"
								/>
								<circle cx="126" cy="71" r="4.5" fill="#ff79c6" />
							</g>
						</defs>
						<path
							d="M86 144h43m-28-22-3 21h19l-3-21"
							fill="#44465b"
							stroke="#777a92"
							strokeWidth="2"
							strokeLinejoin="round"
						/>
						<rect
							x="29"
							y="27"
							width="157"
							height="100"
							rx="9"
							fill="#11121a"
							stroke="#86869d"
						/>
						<use href={`#${id}-session`} x="35.5" y="33.5" />
						<path
							d="M169 77h62"
							stroke="#ff90cf"
							strokeWidth="2"
							strokeLinecap="round"
							strokeDasharray="2 5"
						/>
						<rect
							x="221"
							y="58"
							width="145"
							height="89"
							rx="9"
							fill="#11121a"
							stroke="#999ab2"
						/>
						<use
							href={`#${id}-session`}
							transform="translate(227 64) scale(.925)"
						/>
						<path d="M211 146h165q-2 7-11 7H222q-9 0-11-7Z" fill="#9698ae" />
						<path d="M278 146h31l-3 3h-25Z" fill="#505165" />
						<circle cx="203" cy="77" r="13" fill="#21232e" stroke="#ff90cf" />
						<path
							d="m197 77 4 4 8-8"
							fill="none"
							stroke="#ff90cf"
							strokeWidth="2.25"
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
					</>
				) : mobile ? (
					[0, 1, 2].map((n) => (
						<g
							key={n}
							transform={`translate(${57 + n * 99},${n === 1 ? 13 : 30})`}
						>
							<rect
								width="88"
								height="170"
								rx="16"
								fill="#14151f"
								stroke={n === 1 ? "#bd93f9" : "#454357"}
							/>
							<rect x="33" y="7" width="22" height="3" rx="2" fill="#4b485e" />
							<circle cx="44" cy="27" r="8" fill="#bd93f9" />
							<path d="M42 23h4v6h-4z" fill="#282a36" />
							{[0, 1, 2].map((line) => (
								<g key={line}>
									<rect
										x={line % 2 ? 9 : 21}
										y={44 + line * 29}
										width="59"
										height="23"
										rx="8"
										fill={line % 2 ? "#2c2d3c" : "#594872"}
									/>
									<path
										d={`M${line % 2 ? 16 : 28} ${53 + line * 29}h36m-36 6h24`}
										stroke="#e1d9f0"
										strokeOpacity=".65"
										strokeWidth="2"
										strokeLinecap="round"
									/>
								</g>
							))}
							<rect
								x="9"
								y="137"
								width="70"
								height="20"
								rx="10"
								fill="#333241"
							/>
							<circle cx="68" cy="147" r="6" fill="#ff79c6" />
						</g>
					))
				) : (
					<>
						<rect
							x="28"
							y="25"
							width="344"
							height="174"
							rx="12"
							fill="#11121a"
							stroke="#555264"
						/>
						<rect
							x="138"
							y="33"
							width="130"
							height="20"
							rx="8"
							fill="#242432"
							stroke="#555264"
						/>
						{[0, 1, 2, 3].map((n) => (
							<circle
								key={n}
								cx={151 + n * 23}
								cy="43"
								r="4"
								fill={n === 2 ? "#de8663" : "#a69aff"}
							/>
						))}
						<rect x="38" y="64" width="64" height="115" rx="7" fill="#272834" />
						{[0, 1, 2, 3].map((n) => (
							<g key={n}>
								<circle
									cx="49"
									cy={78 + n * 24}
									r="4"
									fill={n === 1 ? "#de8663" : "#a69aff"}
								/>
								<path
									d={`M59 ${78 + n * 24}h28`}
									stroke="#797789"
									strokeWidth="3"
									strokeLinecap="round"
								/>
							</g>
						))}
						{[0, 1].map((n) => (
							<g key={n} transform={`translate(${112 + n * 125},64)`}>
								<rect
									width="115"
									height="115"
									rx="8"
									fill="#282a36"
									stroke={n ? "#575566" : "#8c95ff"}
								/>
								<circle
									cx="12"
									cy="13"
									r="4"
									fill={n ? "#de8663" : "#a69aff"}
								/>
								<path
									d="M23 13h48"
									stroke="#858293"
									strokeWidth="3"
									strokeLinecap="round"
								/>
								{browser && n ? (
									<>
										<rect
											x="8"
											y="27"
											width="99"
											height="17"
											rx="6"
											fill="#393848"
										/>
										<rect
											x="8"
											y="51"
											width="99"
											height="57"
											rx="4"
											fill="#1b1c27"
										/>
										<path
											d="M19 65h56m-56 9h75m-75 9h50"
											stroke="#a69aff"
											strokeWidth="3"
										/>
									</>
								) : (
									<>
										<rect
											x="24"
											y="29"
											width="82"
											height="21"
											rx="7"
											fill="#3c3c4b"
										/>
										{[0, 1, 2, 3].map((l) => (
											<path
												key={l}
												d={`M12 ${62 + l * 8}h${[83, 70, 88, 53][l]}`}
												stroke={code && l % 2 ? "#a5dcb4" : "#b6b3c6"}
												strokeOpacity=".8"
												strokeWidth="2"
												strokeLinecap="round"
											/>
										))}
										<rect
											x="8"
											y="101"
											width="99"
											height="24"
											rx="9"
											fill="#333544"
											stroke="#ff79c6"
											strokeOpacity={n ? 0 : 0.7}
										/>
									</>
								)}
							</g>
						))}
					</>
				)}
			</svg>
		</div>
	);
}
