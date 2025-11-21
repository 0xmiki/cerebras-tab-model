# shell.nix – Bun edition (2025 meta)
{ pkgs ? import <nixpkgs> {} }:

pkgs.mkShell {
  name = "vscode-ext-bun";

  nativeBuildInputs = with pkgs; [
    bun           
    nodejs   
  ];
}