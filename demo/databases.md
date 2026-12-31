# Database basics

## Tables and keys
A relational database stores data in tables made of rows and columns. A primary key is a column, or a set of columns, whose value identifies each row of a table. A primary key must be unique and cannot be NULL. A foreign key is a column that refers to a primary or unique key, so that rows in two tables can be linked. A database that enforces foreign keys refuses a value that matches no row in the referenced table.

## Queries
SQL is the usual language for working with relational databases. The SELECT statement reads rows, INSERT adds rows, UPDATE changes rows and DELETE removes rows. The WHERE clause filters rows before they are grouped, and the HAVING clause filters groups after they are formed. An inner join returns only the pairs of rows that match the join condition. A left join keeps every row of the left table and fills the right table's columns with NULL when there is no match. NULL means that a value is missing or unknown, so SQL tests for it with IS NULL and not with an equals sign.

## Normalization
Normalization organizes tables so that each fact is stored once, which prevents data from contradicting itself. A table in first normal form holds a single value in each column of each row. A table in second normal form is in first normal form, and none of its non-key columns depends on only part of a candidate key. A table in third normal form is in second normal form, and its non-key columns do not depend on other non-key columns.

## Indexes
An index is an extra data structure that helps a database find rows without reading the whole table. Indexes make many searches faster, but they take up space and make inserts, updates and deletes slower. Many relational databases use a B-tree as their default kind of index.

## Transactions
A transaction is a group of operations that the database treats as one unit of work. COMMIT makes the changes of a transaction permanent, and ROLLBACK undoes them. Atomicity means that all of a transaction's changes happen or none of them do. Consistency means that a transaction takes the database from one state that obeys its rules to another such state. Isolation limits how transactions that run at the same time affect each other, and the isolation level sets how strict that limit is. Durability means that committed changes survive a crash.
