{
  lib,
  buildNpmPackage,
  nodejs_22,
  git,
  makeWrapper,
}:
buildNpmPackage {
  pname = "5etools-mcp";
  version = "1.0.0";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./package.json
      ./package-lock.json
      ./tsconfig.json
      ./src
    ];
  };
  nodejs = nodejs_22;
  npmDepsHash = "sha256-jaRCbmUB16UXkAu+/c3NFX2zsnTV7ruzRmfQPw9KdxM=";
  nativeBuildInputs = [ makeWrapper ];
  installPhase = ''
    runHook preInstall
    npm prune --omit=dev
    mkdir -p $out/lib/5etools-mcp $out/bin
    cp -r package.json dist node_modules $out/lib/5etools-mcp/
    makeWrapper ${nodejs_22}/bin/node $out/bin/5etools-mcp \
      --add-flags $out/lib/5etools-mcp/dist/index.js \
      --prefix PATH : ${lib.makeBinPath [ git ]}
    runHook postInstall
  '';
  meta.mainProgram = "5etools-mcp";
}
