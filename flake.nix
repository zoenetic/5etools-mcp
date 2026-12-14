{
  description = "MCP server over a self-hosted copy of 5etools";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11-small";

  outputs =
    { nixpkgs, ... }:
    let
      forAll = nixpkgs.lib.genAttrs [
        "x86_64-linux"
        "aarch64-linux"
      ];
    in
    {
      packages = forAll (system: {
        default = nixpkgs.legacyPackages.${system}.callPackage ./package.nix { };
      });
    };
}
