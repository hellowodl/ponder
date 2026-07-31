{
  description = "Reproducible Ponder cache flush benchmark toolchain";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { nixpkgs, ... }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
    in {
      devShells = forAllSystems (system:
        let pkgs = import nixpkgs { inherit system; };
        in {
          default = pkgs.mkShell {
            packages = with pkgs; [
              foundry
              nodejs_24
              pnpm
            ];

            shellHook = ''
              export COREPACK_HOME="$PWD/.cache/corepack"
              export PNPM_HOME="$PWD/.cache/pnpm"
              export PATH="$PNPM_HOME:$PATH"
            '';
          };
        });
    };
}
