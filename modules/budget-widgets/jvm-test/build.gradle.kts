// Runs the widget core (android/src/main/java/app/budget/widgets/core, pure Kotlin) on the JVM.
// Run: gradle -p modules/budget-widgets/jvm-test test
plugins {
  kotlin("jvm") version "2.1.21"
}

repositories { mavenCentral() }

kotlin { jvmToolchain(21) }

sourceSets {
  main { kotlin.srcDir("../android/src/main/java/app/budget/widgets/core") }
  test { kotlin.srcDir("src/test/kotlin") }
}

dependencies {
  testImplementation(kotlin("test"))
  testImplementation("org.json:json:20240303") // reads tests/fixtures/keypad-vectors.json; tests only
}

tasks.test {
  useJUnitPlatform()
  systemProperty("vectors", rootDir.resolve("../../../tests/fixtures/keypad-vectors.json").canonicalPath)
  testLogging { events("failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
