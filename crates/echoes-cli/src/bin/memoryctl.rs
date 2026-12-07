fn main() {
    match echoes_cli::run(std::env::args().skip(1).collect()) {
        Ok(output) => {
            if !output.is_empty() {
                println!("{output}");
            }
        }
        Err(error) => {
            eprintln!("memoryctl: {error}");
            std::process::exit(1);
        }
    }
}
