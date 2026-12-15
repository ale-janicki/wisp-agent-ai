import Testing
@testable import WispCore

@Suite struct TaskAddTests {
    @Test func plainTextGoesToGeral() {
        #expect(TaskList.splitFront("comprar leite") == ("Geral", "comprar leite"))
    }

    @Test func frontPrefixIsSplit() {
        #expect(TaskList.splitFront("Wisp: ajustar a aba") == ("Wisp", "ajustar a aba"))
    }

    @Test func longOrEmptyPartsFallBack() {
        let long = String(repeating: "a", count: 31)
        #expect(TaskList.splitFront("\(long): x").front == "Geral")
        #expect(TaskList.splitFront("Wisp: ").front == "Geral")
        #expect(TaskList.splitFront("http://x.com").front == "Geral")
    }

    @Test func addCommandQuotesQuotesDollarAndAccents() {
        let command = TaskList.addCommand(
            template: "tool add --chave {key} --frente {front} {text}",
            input: "Ação: it's $HOME `x` \"y\" ç", key: "manual-1")
        #expect(command == "tool add --chave 'manual-1' --frente 'Ação' 'it'\\''s $HOME `x` \"y\" ç'")
    }
}
