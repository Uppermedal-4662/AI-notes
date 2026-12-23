//! Desktop executable entry point for AutoNotes.
//! On release Windows builds, hide the console window so double-clicking a
//! `.snote` file opens directly into the GUI.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    autonotes_lib::run();
}
